const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const { pool } = require('../db');
const { requireAuth, requireAuthSse } = require('../middleware/auth');
const { parseWithSchema } = require('../middleware/validate');
const { addSseClient, broadcastOrderEvent } = require('../events');
const { deductInventoryForOrder, restoreInventoryForOrder } = require('../services/inventory');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();

const VALID_STATUSES = ['Pendiente', 'En preparación', 'Listo', 'Entregado', 'Cancelado'];
const VALID_ORDER_TYPES = ['En mesa', 'Para llevar'];
const SINGLE_PAYMENT_METHODS = ['Efectivo', 'Tarjeta', 'Nequi / QR'];
const VALID_DISCOUNT_TYPES = ['none', 'percent', 'fixed'];

const ALLOWED_TRANSITIONS = {
  Pendiente: new Set(['En preparación', 'Cancelado']),
  'En preparación': new Set(['Listo', 'Cancelado']),
  Listo: new Set(['Entregado', 'Cancelado']),
  Entregado: new Set(),
  Cancelado: new Set(),
};

const nonNegInt = (msg) =>
  z.preprocess(
    (v) => (v === undefined || v === null || v === '' ? 0 : Number(v)),
    z
      .number({ invalid_type_error: msg })
      .refine((n) => Number.isFinite(n) && n >= 0, msg)
      .transform((n) => Math.round(n))
  );

const orderItemSchema = z.object({
  product_id: z
    .number({ invalid_type_error: 'Producto inválido en el pedido.' })
    .int('Producto inválido en el pedido.')
    .positive('Producto inválido en el pedido.'),
  quantity: z
    .number({ invalid_type_error: 'Las cantidades deben ser mayores que cero.' })
    .int('Las cantidades deben ser mayores que cero.')
    .positive('Las cantidades deben ser mayores que cero.'),
  note: z.string().trim().max(120).optional().default(''),
  modifier_ids: z
    .array(z.number().int().positive())
    .optional()
    .default([]),
});

const paymentPartSchema = z.object({
  method: z.enum(SINGLE_PAYMENT_METHODS, {
    errorMap: () => ({ message: 'Método de pago inválido.' }),
  }),
  amount: z
    .number({ invalid_type_error: 'El monto del pago debe ser un número positivo.' })
    .int('El monto del pago debe ser entero en COP.')
    .positive('Cada parte del pago debe ser mayor que cero.'),
});

const orderPayloadSchema = z.object({
  customer_name: z
    .string({ required_error: 'El nombre del cliente es obligatorio.' })
    .trim()
    .min(1, 'El nombre del cliente es obligatorio.')
    .max(120, 'El nombre del cliente es demasiado largo.'),
  table_number: z.string().trim().max(40).optional(),
  order_type: z
    .string()
    .optional()
    .transform((v) => (VALID_ORDER_TYPES.includes(v) ? v : 'En mesa')),
  payment_method: z
    .string()
    .optional()
    .default('Efectivo'),
  payments: z.array(paymentPartSchema).optional(),
  discount_type: z
    .enum(VALID_DISCOUNT_TYPES, {
      errorMap: () => ({ message: 'Tipo de descuento inválido.' }),
    })
    .optional()
    .default('none'),
  discount_value: nonNegInt('El valor del descuento no puede ser negativo.').optional().default(0),
  tip_amount: nonNegInt('La propina no puede ser negativa.').optional().default(0),
  cash_received: z
    .preprocess(
      (v) => (v === undefined || v === null || v === '' ? null : Number(v)),
      z
        .number({ invalid_type_error: 'El efectivo recibido debe ser un número válido.' })
        .refine((n) => Number.isFinite(n) && n >= 0, 'El efectivo recibido no puede ser negativo.')
        .transform((n) => Math.round(n))
        .nullable()
    )
    .optional()
    .default(null),
  items: z
    .array(orderItemSchema, {
      required_error: 'Cada pedido debe contener al menos un producto.',
      invalid_type_error: 'Cada pedido debe contener al menos un producto.',
    })
    .min(1, 'Cada pedido debe contener al menos un producto.'),
});

const statusUpdateSchema = z.object({
  status: z.enum(VALID_STATUSES, {
    errorMap: () => ({ message: `Estado inválido. Debe ser: ${VALID_STATUSES.join(', ')}.` }),
  }),
  cancellation_reason: z.string().trim().max(300).optional(),
});

const ORDER_SELECT_SQL = `
  SELECT
    o.id,
    o.order_number,
    o.customer_name,
    o.table_id,
    o.table_number,
    o.order_type,
    o.payment_method,
    o.status,
    o.subtotal,
    o.discount_type,
    o.discount_value,
    o.discount_amount,
    o.tip_amount,
    o.total,
    o.cash_received,
    o.change_amount,
    o.cancellation_reason,
    o.cancelled_at,
    o.created_at,
    o.updated_at,
    u.name AS created_by_name,
    cu.name AS cancelled_by_name,
    COALESCE(
      (SELECT json_agg(
         json_build_object(
           'id', oi.id,
           'product_id', oi.product_id,
           'product_name', oi.product_name,
           'unit_price', oi.unit_price,
           'quantity', oi.quantity,
           'subtotal', oi.subtotal,
           'note', oi.note,
           'modifiers', oi.modifiers,
           'modifiers_total', oi.modifiers_total
         ) ORDER BY oi.id ASC
       )
       FROM order_items oi
       WHERE oi.order_id = o.id),
      '[]'::json
    ) AS items,
    COALESCE(
      (SELECT json_agg(
         json_build_object(
           'id', op.id,
           'method', op.method,
           'amount', op.amount
         ) ORDER BY op.id ASC
       )
       FROM order_payments op
       WHERE op.order_id = o.id),
      '[]'::json
    ) AS payments
  FROM orders o
  LEFT JOIN users u ON u.id = o.created_by
  LEFT JOIN users cu ON cu.id = o.cancelled_by
`;

async function fetchOrderById(clientOrPool, orderId) {
  const { rows } = await clientOrPool.query(`${ORDER_SELECT_SQL} WHERE o.id = $1`, [orderId]);
  return rows[0] || null;
}

function makeHttpError(status, message) {
  const err = new Error(message);
  err.httpStatus = status;
  return err;
}

/**
 * Resuelve mesa, productos, modificadores, descuentos, propina y pagos mixtos/efectivo dentro de una transacción.
 */
async function resolveOrderComputation(client, payload) {
  const targetTableName =
    payload.table_number && payload.table_number.trim()
      ? payload.table_number.trim()
      : payload.order_type === 'Para llevar'
        ? 'Para llevar'
        : 'Mostrador';

  const { rows: tableRows } = await client.query(
    'SELECT id, name, active FROM dining_tables WHERE lower(name) = lower($1)',
    [targetTableName]
  );
  if (tableRows.length === 0 || !tableRows[0].active) {
    throw makeHttpError(400, `La mesa "${targetTableName}" no existe o no está activa.`);
  }
  const table = tableRows[0];

  // Cargar productos
  const productIds = [...new Set(payload.items.map((i) => i.product_id))];
  const { rows: productRows } = await client.query(
    'SELECT id, name, category, price, available FROM products WHERE id = ANY($1::int[])',
    [productIds]
  );
  const productMap = new Map(productRows.map((p) => [p.id, p]));

  // Cargar modificadores referenciados
  const allModifierIds = [...new Set(payload.items.flatMap((i) => i.modifier_ids || []))];
  let modifierMap = new Map();
  if (allModifierIds.length > 0) {
    const { rows: modRows } = await client.query(
      'SELECT id, name, group_name, extra_price, applies_to_category, active FROM product_modifiers WHERE id = ANY($1::int[])',
      [allModifierIds]
    );
    modifierMap = new Map(modRows.map((m) => [m.id, m]));
  }

  const resolvedItems = [];
  let itemsSubtotal = 0;

  for (const item of payload.items) {
    const product = productMap.get(item.product_id);
    if (!product) {
      throw makeHttpError(404, `El producto con ID ${item.product_id} no existe.`);
    }
    if (!product.available) {
      throw makeHttpError(400, `El producto "${product.name}" no está disponible.`);
    }
    if (product.price < 0) {
      throw makeHttpError(400, 'Los precios no pueden ser negativos.');
    }

    const uniqueModIds = [...new Set(item.modifier_ids || [])];
    const resolvedModifiers = [];
    let modifiersTotal = 0;

    for (const modId of uniqueModIds) {
      const mod = modifierMap.get(modId);
      if (!mod || !mod.active) {
        throw makeHttpError(400, `El modificador con ID ${modId} no existe o no está activo.`);
      }
      if (mod.applies_to_category && mod.applies_to_category !== product.category) {
        throw makeHttpError(
          400,
          `El modificador "${mod.name}" no aplica para la categoría "${product.category}".`
        );
      }
      modifiersTotal += mod.extra_price;
      resolvedModifiers.push({
        id: mod.id,
        name: mod.name,
        group_name: mod.group_name,
        extra_price: mod.extra_price,
      });
    }

    const effectiveUnitPrice = product.price + modifiersTotal;
    const lineSubtotal = effectiveUnitPrice * item.quantity;
    itemsSubtotal += lineSubtotal;

    resolvedItems.push({
      product_id: product.id,
      product_name: product.name,
      unit_price: product.price,
      modifiers_total: modifiersTotal,
      modifiers: resolvedModifiers,
      quantity: item.quantity,
      subtotal: lineSubtotal,
      note: item.note || '',
    });
  }

  // Cálculo de descuento
  let discountAmount = 0;
  let discountValue = payload.discount_value || 0;
  const discountType = payload.discount_type || 'none';

  if (discountType === 'percent') {
    if (discountValue > 100) {
      throw makeHttpError(400, 'El descuento porcentual no puede superar el 100%.');
    }
    discountAmount = Math.round((itemsSubtotal * discountValue) / 100);
  } else if (discountType === 'fixed') {
    if (discountValue > itemsSubtotal) {
      throw makeHttpError(400, 'El descuento fijo no puede superar el subtotal del pedido.');
    }
    discountAmount = discountValue;
  } else {
    discountValue = 0;
  }

  const tipAmount = payload.tip_amount || 0;
  const total = Math.max(0, itemsSubtotal - discountAmount + tipAmount);

  // Resolución de pagos (simple o mixto) y cálculo de cambio en efectivo
  let resolvedPayments = [];
  let paymentMethodLabel = 'Efectivo';

  if (Array.isArray(payload.payments) && payload.payments.length > 0) {
    const sumPayments = payload.payments.reduce((acc, p) => acc + p.amount, 0);
    if (sumPayments !== total) {
      throw makeHttpError(
        400,
        `La suma de los pagos (${sumPayments}) debe coincidir exactamente con el total (${total}).`
      );
    }
    resolvedPayments = payload.payments;
    const distinctMethods = new Set(resolvedPayments.map((p) => p.method));
    paymentMethodLabel = distinctMethods.size > 1 ? 'Mixto' : resolvedPayments[0].method;
  } else {
    const chosenMethod = SINGLE_PAYMENT_METHODS.includes(payload.payment_method)
      ? payload.payment_method
      : null;
    if (!chosenMethod) {
      throw makeHttpError(400, 'Debes indicar un método de pago válido o desglosar el pago mixto.');
    }
    paymentMethodLabel = chosenMethod;
    if (total > 0) {
      resolvedPayments = [{ method: chosenMethod, amount: total }];
    }
  }

  const cashPortion = resolvedPayments
    .filter((p) => p.method === 'Efectivo')
    .reduce((acc, p) => acc + p.amount, 0);

  let cashReceived = payload.cash_received;
  let changeAmount = 0;

  if (cashReceived !== null && cashReceived !== undefined) {
    if (cashPortion === 0 && cashReceived > 0) {
      throw makeHttpError(400, 'No se puede registrar efectivo recibido sin un monto pagado en efectivo.');
    }
    if (cashReceived < cashPortion) {
      throw makeHttpError(400, 'El efectivo recibido es menor al monto a pagar en efectivo.');
    }
    changeAmount = cashReceived - cashPortion;
  } else if (cashPortion > 0) {
    cashReceived = cashPortion;
    changeAmount = 0;
  }

  return {
    table,
    resolvedItems,
    itemsSubtotal,
    discountType,
    discountValue,
    discountAmount,
    tipAmount,
    total,
    paymentMethodLabel,
    resolvedPayments,
    cashReceived,
    changeAmount,
  };
}

const ALL_PAYMENT_LABELS = ['Efectivo', 'Tarjeta', 'Nequi / QR', 'Mixto'];
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function replaceOrderItemsAndPayments(client, orderId, calc) {
  await client.query('DELETE FROM order_items WHERE order_id = $1', [orderId]);
  for (const it of calc.resolvedItems) {
    await client.query(
      `INSERT INTO order_items (
         order_id, product_id, product_name, unit_price, quantity, subtotal, note, modifiers, modifiers_total
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        orderId,
        it.product_id,
        it.product_name,
        it.unit_price,
        it.quantity,
        it.subtotal,
        it.note,
        JSON.stringify(it.modifiers),
        it.modifiers_total,
      ]
    );
  }

  await client.query('DELETE FROM order_payments WHERE order_id = $1', [orderId]);
  for (const pay of calc.resolvedPayments) {
    await client.query(
      'INSERT INTO order_payments (order_id, method, amount) VALUES ($1, $2, $3)',
      [orderId, pay.method, pay.amount]
    );
  }
}

// GET /api/orders/stream — Server-Sent Events en tiempo real (Cocina y Caja)
router.get('/stream', requireAuthSse, (req, res) => {
  addSseClient(req, res, req.user);
});

// GET /api/orders/cashiers — Lista de cajeros para filtrar pedidos
router.get('/cashiers', requireAuth, async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, name, role FROM users WHERE active = TRUE ORDER BY name ASC'
    );
    return res.json({ cashiers: rows });
  } catch (err) {
    return next(err);
  }
});

// GET /api/orders/kitchen — Tablero de cocina (Pendiente, En preparación, Listo)
router.get('/kitchen', requireAuth, async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `${ORDER_SELECT_SQL}
       WHERE o.status IN ('Pendiente', 'En preparación', 'Listo')
       ORDER BY o.created_at ASC, o.id ASC`
    );
    return res.json({ orders: rows });
  } catch (err) {
    return next(err);
  }
});

// GET /api/orders — Con paginación y filtros por fecha, cajero, modalidad y método de pago
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const { status, search, date_from, date_to, cashier_id, order_type, payment_method } = req.query;
    const rawPage = req.query.page !== undefined ? Number(req.query.page) : 1;
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 50;

    if (!Number.isInteger(rawPage) || rawPage < 1) {
      return res.status(400).json({ error: 'Número de página inválido.' });
    }
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
      return res.status(400).json({ error: 'El límite por página debe estar entre 1 y 100.' });
    }

    const conditions = [];
    const params = [];

    if (status && status !== 'Todos') {
      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({ error: 'Filtro de estado inválido.' });
      }
      params.push(status);
      conditions.push(`o.status = $${params.length}`);
    }

    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      conditions.push(`(o.customer_name ILIKE $${params.length} OR o.order_number ILIKE $${params.length})`);
    }

    if (date_from && String(date_from).trim()) {
      const df = String(date_from).trim();
      if (!ISO_DATE_RE.test(df)) {
        return res.status(400).json({ error: 'Formato de fecha inicial inválido (usa YYYY-MM-DD).' });
      }
      params.push(df);
      conditions.push(`(o.created_at AT TIME ZONE 'America/Bogota')::date >= $${params.length}::date`);
    }

    if (date_to && String(date_to).trim()) {
      const dt = String(date_to).trim();
      if (!ISO_DATE_RE.test(dt)) {
        return res.status(400).json({ error: 'Formato de fecha final inválido (usa YYYY-MM-DD).' });
      }
      params.push(dt);
      conditions.push(`(o.created_at AT TIME ZONE 'America/Bogota')::date <= $${params.length}::date`);
    }

    if (cashier_id && String(cashier_id).trim() !== 'Todos') {
      const cid = Number(cashier_id);
      if (!Number.isInteger(cid) || cid <= 0) {
        return res.status(400).json({ error: 'ID de cajero inválido en el filtro.' });
      }
      params.push(cid);
      conditions.push(`o.created_by = $${params.length}`);
    }

    if (order_type && order_type !== 'Todas') {
      if (!VALID_ORDER_TYPES.includes(order_type)) {
        return res.status(400).json({ error: 'Filtro de modalidad inválido.' });
      }
      params.push(order_type);
      conditions.push(`o.order_type = $${params.length}`);
    }

    if (payment_method && payment_method !== 'Todos') {
      if (!ALL_PAYMENT_LABELS.includes(payment_method)) {
        return res.status(400).json({ error: 'Filtro de método de pago inválido.' });
      }
      params.push(payment_method);
      conditions.push(`o.payment_method = $${params.length}`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (rawPage - 1) * rawLimit;

    const { rows: totalRows } = await pool.query(
      `SELECT COUNT(*)::int AS total FROM orders o ${where}`,
      params
    );
    const total = totalRows[0].total;
    const totalPages = Math.max(1, Math.ceil(total / rawLimit));

    const dataParams = [...params, rawLimit, offset];
    const { rows } = await pool.query(
      `${ORDER_SELECT_SQL} ${where}
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams
    );

    const { rows: countRows } = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE (created_at AT TIME ZONE 'America/Bogota')::date = (NOW() AT TIME ZONE 'America/Bogota')::date)::int AS total_orders,
         COUNT(*) FILTER (WHERE status = 'Pendiente')::int AS pending_count,
         COUNT(*) FILTER (WHERE status = 'En preparación')::int AS preparing_count,
         COUNT(*) FILTER (WHERE status = 'Listo')::int AS ready_count,
         COUNT(*) FILTER (WHERE (created_at AT TIME ZONE 'America/Bogota')::date = (NOW() AT TIME ZONE 'America/Bogota')::date AND status = 'Entregado')::int AS delivered_count,
         COUNT(*) FILTER (WHERE (created_at AT TIME ZONE 'America/Bogota')::date = (NOW() AT TIME ZONE 'America/Bogota')::date AND status = 'Cancelado')::int AS cancelled_count,
         COALESCE(SUM(total) FILTER (
           WHERE status <> 'Cancelado'
             AND (created_at AT TIME ZONE 'America/Bogota')::date = (NOW() AT TIME ZONE 'America/Bogota')::date
         ), 0)::bigint AS total_sales
       FROM orders`
    );

    return res.json({
      orders: rows,
      summary: countRows[0],
      pagination: {
        page: rawPage,
        limit: rawLimit,
        total,
        totalPages,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/orders/:id
router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de pedido inválido.' });
    }

    const order = await fetchOrderById(pool, id);
    if (!order) {
      return res.status(404).json({ error: 'Pedido no encontrado.' });
    }

    return res.json({ order });
  } catch (err) {
    return next(err);
  }
});

// POST /api/orders
router.post('/', requireAuth, async (req, res, next) => {
  const parsed = parseWithSchema(orderPayloadSchema, req.body || {});
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, errors: parsed.errors });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const calc = await resolveOrderComputation(client, parsed.data);

    // Vincular a la caja abierta actual si existe una
    const { rows: openRegRows } = await client.query(
      "SELECT id FROM cash_registers WHERE status = 'Abierta' ORDER BY opened_at DESC LIMIT 1"
    );
    const activeRegisterId = openRegRows[0]?.id || null;

    const tempNumber = `TMP-${crypto.randomUUID().slice(0, 8)}`;
    const { rows: orderRows } = await client.query(
      `INSERT INTO orders (
         order_number, customer_name, table_id, table_number, order_type,
         payment_method, status, subtotal, discount_type, discount_value,
         discount_amount, tip_amount, total, cash_received, change_amount, created_by, cash_register_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'Pendiente', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       RETURNING id`,
      [
        tempNumber,
        parsed.data.customer_name,
        calc.table.id,
        calc.table.name,
        parsed.data.order_type,
        calc.paymentMethodLabel,
        calc.itemsSubtotal,
        calc.discountType,
        calc.discountValue,
        calc.discountAmount,
        calc.tipAmount,
        calc.total,
        calc.cashReceived,
        calc.changeAmount,
        req.user.id,
        activeRegisterId,
      ]
    );

    const orderId = orderRows[0].id;
    const finalOrderNumber = `PED-${1000 + orderId}`;
    await client.query('UPDATE orders SET order_number = $1 WHERE id = $2', [finalOrderNumber, orderId]);

    await replaceOrderItemsAndPayments(client, orderId, calc);
    await deductInventoryForOrder(client, orderId, calc.resolvedItems, req.user.id);

    await client.query('COMMIT');
    const order = await fetchOrderById(pool, orderId);
    broadcastOrderEvent('order:created', { order });
    return res.status(201).json({ order });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.httpStatus) {
      return res.status(err.httpStatus).json({ error: err.message });
    }
    return next(err);
  } finally {
    client.release();
  }
});

// PUT /api/orders/:id — Editar pedido solo mientras esté en estado Pendiente
router.put('/:id', requireAuth, async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID de pedido inválido.' });
  }

  const parsed = parseWithSchema(orderPayloadSchema, req.body || {});
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, errors: parsed.errors });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: existingRows } = await client.query(
      'SELECT id, order_number, status, total FROM orders WHERE id = $1 FOR UPDATE',
      [id]
    );

    if (existingRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pedido no encontrado.' });
    }

    if (existingRows[0].status !== 'Pendiente') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Solo se pueden editar pedidos mientras estén en estado Pendiente.',
      });
    }

    const calc = await resolveOrderComputation(client, parsed.data);

    await client.query(
      `UPDATE orders SET
         customer_name = $1,
         table_id = $2,
         table_number = $3,
         order_type = $4,
         payment_method = $5,
         subtotal = $6,
         discount_type = $7,
         discount_value = $8,
         discount_amount = $9,
         tip_amount = $10,
         total = $11,
         cash_received = $12,
         change_amount = $13,
         updated_at = NOW()
       WHERE id = $14`,
      [
        parsed.data.customer_name,
        calc.table.id,
        calc.table.name,
        parsed.data.order_type,
        calc.paymentMethodLabel,
        calc.itemsSubtotal,
        calc.discountType,
        calc.discountValue,
        calc.discountAmount,
        calc.tipAmount,
        calc.total,
        calc.cashReceived,
        calc.changeAmount,
        id,
      ]
    );

    await replaceOrderItemsAndPayments(client, id, calc);
    await restoreInventoryForOrder(client, id, req.user.id, 'Edición de pedido');
    await deductInventoryForOrder(client, id, calc.resolvedItems, req.user.id);

    await client.query('COMMIT');
    const order = await fetchOrderById(pool, id);
    broadcastOrderEvent('order:updated', { order });
    return res.json({ order });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.httpStatus) {
      return res.status(err.httpStatus).json({ error: err.message });
    }
    return next(err);
  } finally {
    client.release();
  }
});

// PATCH /api/orders/:id/status — Máquina de estados estricta
router.patch('/:id/status', requireAuth, async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID de pedido inválido.' });
  }

  const parsed = parseWithSchema(statusUpdateSchema, req.body || {});
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, errors: parsed.errors });
  }

  const newStatus = parsed.data.status;
  const reason = parsed.data.cancellation_reason || '';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: existingRows } = await client.query(
      'SELECT id, order_number, status, total FROM orders WHERE id = $1 FOR UPDATE',
      [id]
    );

    if (existingRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pedido no encontrado.' });
    }

    const currentStatus = existingRows[0].status;

    if (currentStatus === 'Entregado' && newStatus !== 'Entregado') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Un pedido entregado no debe volver a estado pendiente ni modificarse.',
      });
    }

    if (currentStatus === 'Cancelado') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Un pedido cancelado no puede cambiar de estado.',
      });
    }

    if (newStatus === 'Cancelado') {
      if (req.user.role !== 'admin') {
        await client.query('ROLLBACK');
        return res.status(403).json({
          error: 'Solo un administrador puede cancelar pedidos.',
        });
      }
      if (!reason) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: 'Debes indicar un motivo obligatorio para cancelar el pedido.',
        });
      }
    }

    const allowed = ALLOWED_TRANSITIONS[currentStatus] || new Set();
    if (currentStatus !== newStatus && !allowed.has(newStatus)) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `Transición no permitida de "${currentStatus}" a "${newStatus}". Sigue el flujo: Pendiente → En preparación → Listo → Entregado.`,
      });
    }

    if (newStatus === 'Cancelado') {
      await client.query(
        `UPDATE orders
         SET status = 'Cancelado',
             cancellation_reason = $1,
             cancelled_by = $2,
             cancelled_at = NOW(),
             updated_at = NOW()
         WHERE id = $3`,
        [reason, req.user.id, id]
      );
      await restoreInventoryForOrder(client, id, req.user.id, 'Cancelación de pedido');
      await recordAuditLog(client, {
        user: req.user,
        action: 'ORDER_CANCELLED',
        entityType: 'order',
        entityId: id,
        details: {
          order_number: existingRows[0].order_number,
          previous_status: currentStatus,
          reason,
          total: existingRows[0].total,
        },
      });
    } else {
      await client.query(
        'UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2',
        [newStatus, id]
      );
      await recordAuditLog(client, {
        user: req.user,
        action: 'ORDER_STATUS_CHANGE',
        entityType: 'order',
        entityId: id,
        details: {
          order_number: existingRows[0].order_number,
          previous_status: currentStatus,
          new_status: newStatus,
        },
      });
    }

    await client.query('COMMIT');
    const order = await fetchOrderById(pool, id);
    broadcastOrderEvent('order:status', {
      order,
      previous_status: currentStatus,
      new_status: newStatus,
    });
    return res.json({ order });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
