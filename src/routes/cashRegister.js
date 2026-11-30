const express = require('express');
const { z } = require('zod');
const { pool } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { parseWithSchema } = require('../middleware/validate');

const router = express.Router();

const nonNegInt = (msg) =>
  z.preprocess(
    (v) => (v === undefined || v === null || v === '' ? NaN : Number(v)),
    z
      .number({ invalid_type_error: msg })
      .refine((n) => Number.isFinite(n) && n >= 0, msg)
      .transform((n) => Math.round(n))
  );

const openSchema = z.object({
  opening_amount: nonNegInt('El monto inicial debe ser un valor entero no negativo en COP.'),
  notes: z.string().trim().max(300).optional().default(''),
});

const closeSchema = z.object({
  counted_cash: nonNegInt('El monto contado en efectivo debe ser un valor válido no negativo.'),
  notes: z.string().trim().max(300).optional().default(''),
});

const movementSchema = z.object({
  type: z.enum(['Retiro', 'Gasto', 'Ingreso'], {
    errorMap: () => ({ message: 'Tipo inválido. Debe ser Retiro, Gasto o Ingreso.' }),
  }),
  amount: z.preprocess(
    (v) => Number(v),
    z
      .number({ invalid_type_error: 'El monto debe ser un entero positivo en COP.' })
      .int('El monto debe ser un entero en COP.')
      .positive('El monto debe ser mayor que cero.')
  ),
  description: z.string().trim().min(1, 'La descripción es obligatoria.').max(200),
});

/**
 * Calcula los totales de ventas por método de pago, retiros e ingresos para una caja abierta.
 */
async function computeShiftTotals(client, register) {
  const { rows: payRows } = await client.query(
    `SELECT
       COALESCE(SUM(op.amount) FILTER (WHERE op.method = 'Efectivo'), 0)::bigint AS sales_cash,
       COALESCE(SUM(op.amount) FILTER (WHERE op.method = 'Tarjeta'), 0)::bigint AS sales_card,
       COALESCE(SUM(op.amount) FILTER (WHERE op.method = 'Nequi / QR'), 0)::bigint AS sales_nequi
     FROM orders o
     JOIN order_payments op ON op.order_id = o.id
     WHERE o.status <> 'Cancelado'
       AND (o.cash_register_id = $1 OR (o.cash_register_id IS NULL AND o.created_at >= $2))`,
    [register.id, register.opened_at]
  );

  const { rows: movRows } = await client.query(
    `SELECT
       COALESCE(SUM(amount) FILTER (WHERE type IN ('Retiro', 'Gasto')), 0)::bigint AS total_withdrawals,
       COALESCE(SUM(amount) FILTER (WHERE type = 'Ingreso'), 0)::bigint AS total_inflows
     FROM cash_movements
     WHERE cash_register_id = $1`,
    [register.id]
  );

  const salesCash = Number(payRows[0].sales_cash);
  const salesCard = Number(payRows[0].sales_card);
  const salesNequi = Number(payRows[0].sales_nequi);
  const totalSales = salesCash + salesCard + salesNequi;
  const totalWithdrawals = Number(movRows[0].total_withdrawals);
  const totalInflows = Number(movRows[0].total_inflows);
  const expectedCash = register.opening_amount + salesCash + totalInflows - totalWithdrawals;

  return {
    sales_cash: salesCash,
    sales_card: salesCard,
    sales_nequi: salesNequi,
    total_sales: totalSales,
    total_withdrawals: totalWithdrawals,
    total_inflows: totalInflows,
    expected_cash: expectedCash,
  };
}

// GET /api/cash-register/current
router.get('/current', requireAuth, async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT cr.*, u.name AS opened_by_name
       FROM cash_registers cr
       JOIN users u ON u.id = cr.opened_by
       WHERE cr.status = 'Abierta'
       ORDER BY cr.opened_at DESC
       LIMIT 1`
    );

    if (rows.length === 0) {
      return res.json({ register: null });
    }

    const reg = rows[0];
    const totals = await computeShiftTotals(pool, reg);
    const { rows: movements } = await pool.query(
      `SELECT cm.*, u.name AS created_by_name
       FROM cash_movements cm
       LEFT JOIN users u ON u.id = cm.created_by
       WHERE cm.cash_register_id = $1
       ORDER BY cm.created_at DESC, cm.id DESC`,
      [reg.id]
    );

    return res.json({
      register: {
        ...reg,
        ...totals,
        movements,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/cash-register/history
router.get('/history', requireAuth, async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT cr.*, u1.name AS opened_by_name, u2.name AS closed_by_name
       FROM cash_registers cr
       JOIN users u1 ON u1.id = cr.opened_by
       LEFT JOIN users u2 ON u2.id = cr.closed_by
       WHERE cr.status = 'Cerrada'
       ORDER BY cr.closed_at DESC, cr.id DESC
       LIMIT 30`
    );
    return res.json({ history: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/cash-register/open
router.post('/open', requireAuth, async (req, res, next) => {
  const parsed = parseWithSchema(openSchema, req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: openRows } = await client.query(
      "SELECT id FROM cash_registers WHERE status = 'Abierta' FOR UPDATE"
    );
    if (openRows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Ya existe un turno de caja abierto.' });
    }

    const { rows } = await client.query(
      `INSERT INTO cash_registers (opened_by, opening_amount, status, notes)
       VALUES ($1, $2, 'Abierta', $3)
       RETURNING *`,
      [req.user.id, parsed.data.opening_amount, parsed.data.notes]
    );

    await client.query('COMMIT');
    return res.status(201).json({
      register: {
        ...rows[0],
        opened_by_name: req.user.name,
        sales_cash: 0,
        sales_card: 0,
        sales_nequi: 0,
        total_sales: 0,
        total_withdrawals: 0,
        total_inflows: 0,
        expected_cash: rows[0].opening_amount,
        movements: [],
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
});

// POST /api/cash-register/movements
router.post('/movements', requireAuth, async (req, res, next) => {
  const parsed = parseWithSchema(movementSchema, req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: openRows } = await client.query(
      "SELECT id FROM cash_registers WHERE status = 'Abierta' ORDER BY opened_at DESC LIMIT 1 FOR UPDATE"
    );
    if (openRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'No hay una caja abierta para registrar movimientos.' });
    }

    const { rows } = await client.query(
      `INSERT INTO cash_movements (cash_register_id, type, amount, description, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [openRows[0].id, parsed.data.type, parsed.data.amount, parsed.data.description, req.user.id]
    );

    await client.query('COMMIT');
    return res.status(201).json({ movement: { ...rows[0], created_by_name: req.user.name } });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
});

// POST /api/cash-register/close
router.post('/close', requireAuth, async (req, res, next) => {
  const parsed = parseWithSchema(closeSchema, req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: openRows } = await client.query(
      "SELECT * FROM cash_registers WHERE status = 'Abierta' ORDER BY opened_at DESC LIMIT 1 FOR UPDATE"
    );
    if (openRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'No hay ninguna caja abierta para cerrar.' });
    }

    const reg = openRows[0];
    const totals = await computeShiftTotals(client, reg);
    const countedCash = parsed.data.counted_cash;
    const differenceAmount = countedCash - totals.expected_cash;

    const { rows: closedRows } = await client.query(
      `UPDATE cash_registers SET
         status = 'Cerrada',
         closed_by = $1,
         closed_at = NOW(),
         sales_cash = $2,
         sales_card = $3,
         sales_nequi = $4,
         total_sales = $5,
         total_withdrawals = $6,
         total_inflows = $7,
         expected_cash = $8,
         counted_cash = $9,
         difference_amount = $10,
         notes = CASE WHEN $11 <> '' THEN $11 ELSE notes END
       WHERE id = $12
       RETURNING *`,
      [
        req.user.id,
        totals.sales_cash,
        totals.sales_card,
        totals.sales_nequi,
        totals.total_sales,
        totals.total_withdrawals,
        totals.total_inflows,
        totals.expected_cash,
        countedCash,
        differenceAmount,
        parsed.data.notes,
        reg.id,
      ]
    );

    await client.query('COMMIT');
    return res.json({
      report: {
        ...closedRows[0],
        closed_by_name: req.user.name,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
