const express = require('express');
const { z } = require('zod');
const { pool } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { parseWithSchema } = require('../middleware/validate');
const { syncProductAvailability } = require('../services/inventory');

const router = express.Router();

const nonNegNum = (msg) =>
  z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? 0 : Number(v)),
    z
      .number({ invalid_type_error: msg })
      .refine((n) => Number.isFinite(n) && n >= 0, msg)
      .transform((n) => Math.round(n * 100) / 100)
  );

const createIngredientSchema = z.object({
  name: z.string().trim().min(1, 'El nombre del insumo es obligatorio.').max(100),
  unit: z.string().trim().min(1, 'La unidad es obligatoria (ej. g, ml, und).').max(20),
  stock: nonNegNum('El stock inicial no puede ser negativo.'),
  min_stock: nonNegNum('El stock mínimo no puede ser negativo.'),
});

const updateIngredientSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    unit: z.string().trim().min(1).max(20).optional(),
    min_stock: nonNegNum('El stock mínimo no puede ser negativo.').optional(),
    active: z.boolean().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Debes enviar al menos un campo para actualizar.',
  });

const adjustStockSchema = z.object({
  delta: z.preprocess(
    (v) => Number(v),
    z
      .number({ invalid_type_error: 'La cantidad de ajuste debe ser numérica.' })
      .refine((n) => Number.isFinite(n) && n !== 0, 'El ajuste debe ser distinto de cero.')
      .transform((n) => Math.round(n * 100) / 100)
  ),
  reason: z.string().trim().min(1, 'Debes indicar el motivo del ajuste.').max(160),
});

// GET /api/ingredients
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const includeInactive = req.query.includeInactive === 'true';
    const where = includeInactive ? '' : 'WHERE active = TRUE';
    const { rows } = await pool.query(
      `SELECT id, name, unit, stock::float AS stock, min_stock::float AS min_stock,
              (stock <= min_stock) AS low_stock, active, created_at, updated_at
       FROM ingredients ${where}
       ORDER BY (stock <= min_stock) DESC, id ASC`
    );

    const lowStockCount = rows.filter((r) => r.active && r.low_stock).length;
    return res.json({ ingredients: rows, low_stock_count: lowStockCount });
  } catch (err) {
    return next(err);
  }
});

// POST /api/ingredients (solo admin)
router.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const parsed = parseWithSchema(createIngredientSchema, req.body || {});
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    const { name, unit, stock, min_stock } = parsed.data;
    const dup = await pool.query('SELECT id FROM ingredients WHERE lower(name) = lower($1)', [name]);
    if (dup.rows.length > 0) {
      return res.status(409).json({ error: 'Ya existe un insumo con ese nombre.' });
    }

    const { rows } = await pool.query(
      `INSERT INTO ingredients (name, unit, stock, min_stock, active, updated_at)
       VALUES ($1, $2, $3, $4, TRUE, NOW())
       RETURNING id, name, unit, stock::float AS stock, min_stock::float AS min_stock,
                 (stock <= min_stock) AS low_stock, active, created_at, updated_at`,
      [name, unit, stock, min_stock]
    );
    return res.status(201).json({ ingredient: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/ingredients/:id (solo admin)
router.patch('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID de insumo inválido.' });
  }

  const parsed = parseWithSchema(updateIngredientSchema, req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const data = parsed.data;
    const fields = Object.keys(data);
    const setClauses = fields.map((f, idx) => `${f} = $${idx + 1}`);
    setClauses.push('updated_at = NOW()');
    const values = fields.map((f) => data[f]);
    values.push(id);

    const { rows } = await client.query(
      `UPDATE ingredients SET ${setClauses.join(', ')}
       WHERE id = $${values.length}
       RETURNING id, name, unit, stock::float AS stock, min_stock::float AS min_stock,
                 (stock <= min_stock) AS low_stock, active, created_at, updated_at`,
      values
    );

    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Insumo no encontrado.' });
    }

    await syncProductAvailability(client, [id]);
    await client.query('COMMIT');
    return res.json({ ingredient: rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
});

// POST /api/ingredients/:id/adjust — Reabastecer o ajustar stock manualmente (solo admin)
router.post('/:id/adjust', requireAuth, requireAdmin, async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID de insumo inválido.' });
  }

  const parsed = parseWithSchema(adjustStockSchema, req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });

  const { delta, reason } = parsed.data;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: curRows } = await client.query(
      'SELECT id, name, stock::float AS stock FROM ingredients WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (curRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Insumo no encontrado.' });
    }

    const nextStock = Math.round((curRows[0].stock + delta) * 100) / 100;
    if (nextStock < 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'El stock resultante no puede ser negativo.' });
    }

    const { rows: updated } = await client.query(
      `UPDATE ingredients SET stock = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING id, name, unit, stock::float AS stock, min_stock::float AS min_stock,
                 (stock <= min_stock) AS low_stock, active, created_at, updated_at`,
      [nextStock, id]
    );

    await client.query(
      `INSERT INTO inventory_movements (ingredient_id, delta, reason, created_by)
       VALUES ($1, $2, $3, $4)`,
      [id, delta, reason, req.user.id]
    );

    const toggledProducts = await syncProductAvailability(client, [id]);
    await client.query('COMMIT');
    return res.json({ ingredient: updated[0], toggled_products: toggledProducts });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
