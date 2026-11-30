function makeHttpError(status, message) {
  const err = new Error(message);
  err.httpStatus = status;
  return err;
}

/**
 * Sincroniza products.available según el stock de los ingredientes en sus recetas.
 * Si falta algún insumo requerido, marca available = FALSE automáticamente.
 * Si todos los insumos requeridos vuelven a tener stock suficiente, reactiva available = TRUE.
 */
async function syncProductAvailability(client, ingredientIds = []) {
  if (!ingredientIds || ingredientIds.length === 0) return [];

  const { rows: affectedProducts } = await client.query(
    `SELECT DISTINCT product_id
     FROM product_recipes
     WHERE ingredient_id = ANY($1::int[])`,
    [ingredientIds]
  );

  if (affectedProducts.length === 0) return [];
  const productIds = affectedProducts.map((r) => r.product_id);

  const { rows: statusRows } = await client.query(
    `SELECT
       pr.product_id,
       BOOL_AND(i.active AND i.stock >= pr.quantity_required) AS has_stock
     FROM product_recipes pr
     JOIN ingredients i ON i.id = pr.ingredient_id
     WHERE pr.product_id = ANY($1::int[])
     GROUP BY pr.product_id`,
    [productIds]
  );

  const updated = [];
  for (const row of statusRows) {
    const { rows: resRows } = await client.query(
      `UPDATE products
       SET available = $1, updated_at = NOW()
       WHERE id = $2 AND available IS DISTINCT FROM $1
       RETURNING id, name, available`,
      [row.has_stock, row.product_id]
    );
    if (resRows.length > 0) updated.push(resRows[0]);
  }
  return updated;
}

/**
 * Descuenta el stock de insumos para los ítems de un pedido según sus recetas.
 */
async function deductInventoryForOrder(client, orderId, resolvedItems, userId) {
  const qtyByProduct = new Map();
  for (const item of resolvedItems) {
    qtyByProduct.set(item.product_id, (qtyByProduct.get(item.product_id) || 0) + item.quantity);
  }
  const productIds = [...qtyByProduct.keys()];
  if (productIds.length === 0) return;

  const { rows: recipeRows } = await client.query(
    `SELECT pr.product_id, pr.ingredient_id, pr.quantity_required, p.name AS product_name
     FROM product_recipes pr
     JOIN products p ON p.id = pr.product_id
     WHERE pr.product_id = ANY($1::int[])`,
    [productIds]
  );

  if (recipeRows.length === 0) return;

  const requiredByIngredient = new Map();
  const sampleProductByIngredient = new Map();
  for (const r of recipeRows) {
    const orderQty = qtyByProduct.get(r.product_id) || 0;
    const needed = Number(r.quantity_required) * orderQty;
    requiredByIngredient.set(
      r.ingredient_id,
      (requiredByIngredient.get(r.ingredient_id) || 0) + needed
    );
    if (!sampleProductByIngredient.has(r.ingredient_id)) {
      sampleProductByIngredient.set(r.ingredient_id, r.product_name);
    }
  }

  const ingredientIds = [...requiredByIngredient.keys()].sort((a, b) => a - b);
  const { rows: ingRows } = await client.query(
    `SELECT id, name, unit, stock, active
     FROM ingredients
     WHERE id = ANY($1::int[])
     ORDER BY id ASC
     FOR UPDATE`,
    [ingredientIds]
  );

  const ingMap = new Map(ingRows.map((i) => [i.id, i]));
  for (const ingId of ingredientIds) {
    const ing = ingMap.get(ingId);
    const needed = requiredByIngredient.get(ingId);
    const availableStock = ing ? Number(ing.stock) : 0;

    if (!ing || !ing.active || availableStock < needed) {
      await syncProductAvailability(client, ingredientIds);
      throw makeHttpError(
        400,
        `Stock insuficiente de "${ing?.name || 'insumo'}" para preparar "${sampleProductByIngredient.get(ingId)}" (disponible: ${availableStock} ${ing?.unit || ''}, requerido: ${needed} ${ing?.unit || ''}).`
      );
    }
  }

  for (const ingId of ingredientIds) {
    const needed = requiredByIngredient.get(ingId);
    await client.query(
      'UPDATE ingredients SET stock = stock - $1, updated_at = NOW() WHERE id = $2',
      [needed, ingId]
    );
    await client.query(
      `INSERT INTO inventory_movements (ingredient_id, order_id, delta, reason, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [ingId, orderId, -needed, 'Consumo por pedido', userId]
    );
  }

  await syncProductAvailability(client, ingredientIds);
}

/**
 * Revierte los descuentos de inventario asociados a un pedido (al editar o cancelar).
 */
async function restoreInventoryForOrder(client, orderId, userId, reason = 'Reversión por pedido') {
  const { rows: movRows } = await client.query(
    `SELECT ingredient_id, COALESCE(SUM(delta), 0)::numeric AS net_delta
     FROM inventory_movements
     WHERE order_id = $1
     GROUP BY ingredient_id
     HAVING COALESCE(SUM(delta), 0) < 0
     ORDER BY ingredient_id ASC`,
    [orderId]
  );

  if (movRows.length === 0) return;

  const ingredientIds = movRows.map((m) => m.ingredient_id);
  await client.query(
    'SELECT id FROM ingredients WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE',
    [ingredientIds]
  );

  for (const m of movRows) {
    const restoreQty = Math.abs(Number(m.net_delta));
    await client.query(
      'UPDATE ingredients SET stock = stock + $1, updated_at = NOW() WHERE id = $2',
      [restoreQty, m.ingredient_id]
    );
    await client.query(
      `INSERT INTO inventory_movements (ingredient_id, order_id, delta, reason, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [m.ingredient_id, orderId, restoreQty, reason, userId]
    );
  }

  await syncProductAvailability(client, ingredientIds);
}

module.exports = {
  syncProductAvailability,
  deductInventoryForOrder,
  restoreInventoryForOrder,
};
