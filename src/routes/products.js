const express = require('express');
const { z } = require('zod');
const { pool } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { parseWithSchema } = require('../middleware/validate');
const { syncProductAvailability } = require('../services/inventory');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();

const priceField = z.preprocess(
  (val) => (val === '' || val === null || val === undefined ? NaN : Number(val)),
  z
    .number({ invalid_type_error: 'El precio debe ser un número válido en pesos colombianos.' })
    .refine((n) => Number.isFinite(n), 'El precio debe ser un número válido en pesos colombianos.')
    .refine((n) => n >= 0, 'Los precios no pueden ser negativos.')
    .transform((n) => Math.round(n))
);

const createProductSchema = z.object({
  name: z
    .string({ required_error: 'El nombre del producto es obligatorio.' })
    .trim()
    .min(1, 'El nombre del producto es obligatorio.')
    .max(120, 'El nombre no puede superar 120 caracteres.'),
  category: z
    .string({ required_error: 'La categoría es obligatoria.' })
    .trim()
    .min(1, 'La categoría es obligatoria.')
    .max(50),
  price: priceField,
  description: z.string().trim().max(400).optional().default(''),
  icon_key: z
    .string()
    .trim()
    .max(50)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : 'coffee')),
  available: z.boolean().optional().default(true),
});

const updateProductSchema = z
  .object({
    name: z.string().trim().min(1, 'El nombre del producto es obligatorio.').max(120).optional(),
    category: z.string().trim().min(1, 'La categoría es obligatoria.').max(50).optional(),
    price: priceField.optional(),
    description: z.string().trim().max(400).optional(),
    icon_key: z
      .string()
      .trim()
      .max(50)
      .transform((v) => (v && v.length > 0 ? v : 'coffee'))
      .optional(),
    available: z.boolean({ invalid_type_error: 'Disponibilidad inválida.' }).optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'No se enviaron campos para actualizar.',
  });

const recipeSchema = z.object({
  items: z.array(
    z.object({
      ingredient_id: z.number().int().positive('ID de insumo inválido.'),
      quantity_required: z
        .number({ invalid_type_error: 'La cantidad requerida debe ser numérica.' })
        .positive('La cantidad requerida debe ser mayor que cero.'),
    })
  ),
});

async function assertActiveCategory(categoryName) {
  const { rows } = await pool.query(
    'SELECT name FROM categories WHERE lower(name) = lower($1) AND active = TRUE',
    [categoryName]
  );
  return rows[0]?.name || null;
}

// GET /api/products — Cualquier usuario autenticado puede ver el menú
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const { category, search, includeUnavailable } = req.query;
    const conditions = [];
    const params = [];

    if (includeUnavailable !== 'true') {
      conditions.push('available = TRUE');
    }
    if (category && category !== 'Todo') {
      params.push(String(category));
      conditions.push(`category = $${params.length}`);
    }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      conditions.push(`(name ILIKE $${params.length} OR description ILIKE $${params.length})`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await pool.query(
      `SELECT id, name, category, description, price, icon_key, available, created_at, updated_at
       FROM products ${where}
       ORDER BY id ASC`,
      params
    );

    return res.json({ products: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/products — Solo administrador
router.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const parsed = parseWithSchema(createProductSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error, errors: parsed.errors });
    }

    const data = parsed.data;
    const validCat = await assertActiveCategory(data.category);
    if (!validCat) {
      return res.status(400).json({ error: `Categoría inválida o inactiva: "${data.category}".` });
    }

    const { rows } = await pool.query(
      `INSERT INTO products (name, category, description, price, icon_key, available, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       RETURNING id, name, category, description, price, icon_key, available, created_at, updated_at`,
      [data.name, validCat, data.description, data.price, data.icon_key, data.available]
    );

    await recordAuditLog(pool, {
      user: req.user,
      action: 'PRODUCT_CREATED',
      entityType: 'product',
      entityId: rows[0].id,
      details: { name: rows[0].name, category: rows[0].category, price: rows[0].price },
    });

    return res.status(201).json({ product: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/products/:id — Solo administrador
router.patch('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de producto inválido.' });
    }

    const parsed = parseWithSchema(updateProductSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error, errors: parsed.errors });
    }

    const data = parsed.data;
    if (data.category !== undefined) {
      const validCat = await assertActiveCategory(data.category);
      if (!validCat) {
        return res.status(400).json({ error: `Categoría inválida o inactiva: "${data.category}".` });
      }
      data.category = validCat;
    }

    const { rows: oldRows } = await pool.query(
      'SELECT id, name, price, available, category FROM products WHERE id = $1',
      [id]
    );
    if (oldRows.length === 0) {
      return res.status(404).json({ error: 'Producto no encontrado.' });
    }
    const prevProduct = oldRows[0];

    const fields = Object.keys(data);
    const setClauses = fields.map((field, idx) => `${field} = $${idx + 1}`);
    setClauses.push('updated_at = NOW()');
    const values = fields.map((field) => data[field]);
    values.push(id);

    const { rows } = await pool.query(
      `UPDATE products SET ${setClauses.join(', ')} WHERE id = $${values.length}
       RETURNING id, name, category, description, price, icon_key, available, created_at, updated_at`,
      values
    );

    const updated = rows[0];
    if (data.price !== undefined && data.price !== prevProduct.price) {
      await recordAuditLog(pool, {
        user: req.user,
        action: 'PRODUCT_PRICE_CHANGE',
        entityType: 'product',
        entityId: id,
        details: {
          name: updated.name,
          old_price: prevProduct.price,
          new_price: updated.price,
        },
      });
    } else {
      await recordAuditLog(pool, {
        user: req.user,
        action: 'PRODUCT_UPDATED',
        entityType: 'product',
        entityId: id,
        details: { name: updated.name, changes: data },
      });
    }

    return res.json({ product: updated });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/products/:id — Desactiva el producto en vez de borrarlo para preservar historial
router.delete('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de producto inválido.' });
    }

    const { rows } = await pool.query(
      `UPDATE products SET available = FALSE, updated_at = NOW()
       WHERE id = $1
       RETURNING id, name, category, description, price, icon_key, available, created_at, updated_at`,
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Producto no encontrado.' });
    }

    await recordAuditLog(pool, {
      user: req.user,
      action: 'PRODUCT_DEACTIVATED',
      entityType: 'product',
      entityId: id,
      details: { name: rows[0].name },
    });

    return res.json({
      product: rows[0],
      message: 'Producto desactivado correctamente (conservado en historial).',
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/products/:id/recipe
router.get('/:id/recipe', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de producto inválido.' });
    }

    const { rows } = await pool.query(
      `SELECT pr.id, pr.ingredient_id, i.name AS ingredient_name, i.unit,
              pr.quantity_required::float AS quantity_required, i.stock::float AS stock
       FROM product_recipes pr
       JOIN ingredients i ON i.id = pr.ingredient_id
       WHERE pr.product_id = $1
       ORDER BY i.name ASC`,
      [id]
    );
    return res.json({ recipe: rows });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/products/:id/recipe — Configurar receta de insumos de un producto (solo admin)
router.put('/:id/recipe', requireAuth, requireAdmin, async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID de producto inválido.' });
  }

  const parsed = parseWithSchema(recipeSchema, req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: prodRows } = await client.query('SELECT id FROM products WHERE id = $1', [id]);
    if (prodRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Producto no encontrado.' });
    }

    const { rows: oldRecipe } = await client.query(
      'SELECT ingredient_id FROM product_recipes WHERE product_id = $1',
      [id]
    );
    await client.query('DELETE FROM product_recipes WHERE product_id = $1', [id]);

    const affectedIngredientIds = new Set(oldRecipe.map((r) => r.ingredient_id));
    for (const item of parsed.data.items) {
      const { rows: ingCheck } = await client.query(
        'SELECT id FROM ingredients WHERE id = $1',
        [item.ingredient_id]
      );
      if (ingCheck.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: `El insumo ID ${item.ingredient_id} no existe.` });
      }
      await client.query(
        `INSERT INTO product_recipes (product_id, ingredient_id, quantity_required)
         VALUES ($1, $2, $3)
         ON CONFLICT (product_id, ingredient_id)
         DO UPDATE SET quantity_required = EXCLUDED.quantity_required`,
        [id, item.ingredient_id, item.quantity_required]
      );
      affectedIngredientIds.add(item.ingredient_id);
    }

    if (affectedIngredientIds.size > 0) {
      await syncProductAvailability(client, [...affectedIngredientIds]);
    }

    const { rows: saved } = await client.query(
      `SELECT pr.id, pr.ingredient_id, i.name AS ingredient_name, i.unit,
              pr.quantity_required::float AS quantity_required, i.stock::float AS stock
       FROM product_recipes pr
       JOIN ingredients i ON i.id = pr.ingredient_id
       WHERE pr.product_id = $1
       ORDER BY i.name ASC`,
      [id]
    );

    await client.query('COMMIT');
    return res.json({ recipe: saved });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
