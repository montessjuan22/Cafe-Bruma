const express = require('express');
const { z } = require('zod');
const { pool } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { parseWithSchema } = require('../middleware/validate');

const router = express.Router();

const createCategorySchema = z.object({
  name: z
    .string({ required_error: 'El nombre de la categoría es obligatorio.' })
    .trim()
    .min(1, 'El nombre de la categoría es obligatorio.')
    .max(50, 'El nombre no puede superar 50 caracteres.'),
});

const updateCategorySchema = z
  .object({
    name: z.string().trim().min(1, 'El nombre no puede estar vacío.').max(50).optional(),
    active: z.boolean({ invalid_type_error: 'Estado inválido.' }).optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Debes enviar al menos un campo para actualizar.',
  });

// GET /api/categories
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const includeInactive = req.query.includeInactive === 'true';
    const where = includeInactive ? '' : 'WHERE active = TRUE';
    const { rows } = await pool.query(
      `SELECT id, name, active, created_at, updated_at
       FROM categories ${where}
       ORDER BY id ASC`
    );
    return res.json({ categories: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/categories (solo admin)
router.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const parsed = parseWithSchema(createCategorySchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    const { name } = parsed.data;
    const dup = await pool.query('SELECT id FROM categories WHERE lower(name) = lower($1)', [name]);
    if (dup.rows.length > 0) {
      return res.status(409).json({ error: 'Ya existe una categoría con ese nombre.' });
    }

    const { rows } = await pool.query(
      `INSERT INTO categories (name, active, updated_at)
       VALUES ($1, TRUE, NOW())
       RETURNING id, name, active, created_at, updated_at`,
      [name]
    );
    return res.status(201).json({ category: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/categories/:id (solo admin)
router.patch('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID de categoría inválido.' });
  }

  const parsed = parseWithSchema(updateCategorySchema, req.body || {});
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: existingRows } = await client.query(
      'SELECT id, name, active FROM categories WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (existingRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Categoría no encontrada.' });
    }

    const oldName = existingRows[0].name;
    const data = parsed.data;

    if (data.name) {
      const dup = await client.query(
        'SELECT id FROM categories WHERE lower(name) = lower($1) AND id <> $2',
        [data.name, id]
      );
      if (dup.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Ya existe otra categoría con ese nombre.' });
      }
    }

    const nextName = data.name ?? oldName;
    const nextActive = data.active !== undefined ? data.active : existingRows[0].active;

    const { rows: updated } = await client.query(
      `UPDATE categories SET name = $1, active = $2, updated_at = NOW()
       WHERE id = $3
       RETURNING id, name, active, created_at, updated_at`,
      [nextName, nextActive, id]
    );

    if (nextName !== oldName) {
      await client.query(
        'UPDATE products SET category = $1, updated_at = NOW() WHERE category = $2',
        [nextName, oldName]
      );
    }

    await client.query('COMMIT');
    return res.json({ category: updated[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    return next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
