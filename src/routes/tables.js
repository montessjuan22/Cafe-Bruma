const express = require('express');
const { z } = require('zod');
const { pool } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { parseWithSchema } = require('../middleware/validate');

const router = express.Router();

const createTableSchema = z.object({
  name: z
    .string({ required_error: 'El nombre de la mesa es obligatorio.' })
    .trim()
    .min(1, 'El nombre de la mesa es obligatorio.')
    .max(40, 'El nombre de la mesa no puede superar 40 caracteres.'),
  capacity: z.preprocess(
    (v) => (v === undefined || v === '' ? 4 : Number(v)),
    z
      .number({ invalid_type_error: 'La capacidad debe ser un número entero.' })
      .int('La capacidad debe ser un número entero.')
      .positive('La capacidad debe ser mayor que cero.')
  ),
});

const updateTableSchema = z
  .object({
    name: z.string().trim().min(1, 'El nombre no puede estar vacío.').max(40).optional(),
    capacity: z
      .preprocess(
        (v) => Number(v),
        z.number().int().positive('La capacidad debe ser mayor que cero.')
      )
      .optional(),
    active: z.boolean({ invalid_type_error: 'El estado debe ser booleano.' }).optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Debes enviar al menos un campo para actualizar.',
  });

// GET /api/tables
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const includeInactive = req.query.includeInactive === 'true';
    const where = includeInactive ? '' : 'WHERE active = TRUE';
    const { rows } = await pool.query(
      `SELECT id, name, capacity, active, created_at, updated_at
       FROM dining_tables ${where}
       ORDER BY id ASC`
    );
    return res.json({ tables: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/tables (solo admin)
router.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const parsed = parseWithSchema(createTableSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    const { name, capacity } = parsed.data;
    const dup = await pool.query('SELECT id FROM dining_tables WHERE lower(name) = lower($1)', [name]);
    if (dup.rows.length > 0) {
      return res.status(409).json({ error: 'Ya existe una mesa con ese nombre.' });
    }

    const { rows } = await pool.query(
      `INSERT INTO dining_tables (name, capacity, active, updated_at)
       VALUES ($1, $2, TRUE, NOW())
       RETURNING id, name, capacity, active, created_at, updated_at`,
      [name, capacity]
    );
    return res.status(201).json({ table: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/tables/:id (solo admin)
router.patch('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de mesa inválido.' });
    }

    const parsed = parseWithSchema(updateTableSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    const data = parsed.data;
    if (data.name) {
      const dup = await pool.query(
        'SELECT id FROM dining_tables WHERE lower(name) = lower($1) AND id <> $2',
        [data.name, id]
      );
      if (dup.rows.length > 0) {
        return res.status(409).json({ error: 'Ya existe otra mesa con ese nombre.' });
      }
    }

    const fields = Object.keys(data);
    const setClauses = fields.map((f, idx) => `${f} = $${idx + 1}`);
    setClauses.push('updated_at = NOW()');
    const values = fields.map((f) => data[f]);
    values.push(id);

    const { rows } = await pool.query(
      `UPDATE dining_tables SET ${setClauses.join(', ')}
       WHERE id = $${values.length}
       RETURNING id, name, capacity, active, created_at, updated_at`,
      values
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Mesa no encontrada.' });
    }

    return res.json({ table: rows[0] });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
