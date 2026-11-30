const express = require('express');
const { z } = require('zod');
const { pool } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { parseWithSchema } = require('../middleware/validate');

const router = express.Router();

const extraPriceField = z.preprocess(
  (v) => (v === undefined || v === '' ? 0 : Number(v)),
  z
    .number({ invalid_type_error: 'El precio adicional debe ser un número válido.' })
    .refine((n) => Number.isFinite(n) && n >= 0, 'El precio adicional no puede ser negativo.')
    .transform((n) => Math.round(n))
);

const createModifierSchema = z.object({
  name: z.string().trim().min(1, 'El nombre del modificador es obligatorio.').max(80),
  group_name: z.string().trim().min(1, 'El grupo es obligatorio.').max(50),
  extra_price: extraPriceField,
  applies_to_category: z
    .string()
    .trim()
    .max(50)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

const updateModifierSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    group_name: z.string().trim().min(1).max(50).optional(),
    extra_price: extraPriceField.optional(),
    applies_to_category: z
      .string()
      .trim()
      .max(50)
      .nullable()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
    active: z.boolean().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Debes enviar al menos un campo para actualizar.',
  });

// GET /api/modifiers
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const includeInactive = req.query.includeInactive === 'true';
    const where = includeInactive ? '' : 'WHERE active = TRUE';
    const { rows } = await pool.query(
      `SELECT id, name, group_name, extra_price, applies_to_category, active, created_at
       FROM product_modifiers ${where}
       ORDER BY group_name ASC, extra_price ASC, id ASC`
    );
    return res.json({ modifiers: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/modifiers (solo admin)
router.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const parsed = parseWithSchema(createModifierSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    const { name, group_name, extra_price, applies_to_category } = parsed.data;
    const { rows } = await pool.query(
      `INSERT INTO product_modifiers (name, group_name, extra_price, applies_to_category, active)
       VALUES ($1, $2, $3, $4, TRUE)
       RETURNING id, name, group_name, extra_price, applies_to_category, active, created_at`,
      [name, group_name, extra_price, applies_to_category]
    );
    return res.status(201).json({ modifier: rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Ya existe ese modificador en el mismo grupo.' });
    }
    return next(err);
  }
});

// PATCH /api/modifiers/:id (solo admin)
router.patch('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de modificador inválido.' });
    }

    const parsed = parseWithSchema(updateModifierSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    const data = parsed.data;
    const fields = Object.keys(data);
    const setClauses = fields.map((f, idx) => `${f} = $${idx + 1}`);
    const values = fields.map((f) => data[f]);
    values.push(id);

    const { rows } = await pool.query(
      `UPDATE product_modifiers SET ${setClauses.join(', ')}
       WHERE id = $${values.length}
       RETURNING id, name, group_name, extra_price, applies_to_category, active, created_at`,
      values
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Modificador no encontrado.' });
    }
    return res.json({ modifier: rows[0] });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
