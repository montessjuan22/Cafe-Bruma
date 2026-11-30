const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { pool } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { parseWithSchema } = require('../middleware/validate');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();

// Todas las rutas de usuarios requieren ser administrador
router.use(requireAuth, requireAdmin);

const createUserSchema = z.object({
  name: z
    .string({ required_error: 'El nombre es obligatorio.' })
    .trim()
    .min(1, 'El nombre es obligatorio.')
    .max(120, 'El nombre no puede superar 120 caracteres.'),
  email: z
    .string({ required_error: 'El correo electrónico es obligatorio.' })
    .trim()
    .email('Ingresa un correo electrónico válido.')
    .max(160, 'El correo no puede superar 160 caracteres.')
    .transform((v) => v.toLowerCase()),
  password: z
    .string({ required_error: 'La contraseña es obligatoria.' })
    .min(6, 'La contraseña debe tener al menos 6 caracteres.')
    .max(128, 'La contraseña es demasiado larga.'),
  role: z.enum(['admin', 'cajero'], {
    errorMap: () => ({ message: 'El rol debe ser admin o cajero.' }),
  }),
});

const updateUserSchema = z
  .object({
    name: z.string().trim().min(1, 'El nombre no puede estar vacío.').max(120).optional(),
    role: z
      .enum(['admin', 'cajero'], {
        errorMap: () => ({ message: 'El rol debe ser admin o cajero.' }),
      })
      .optional(),
    active: z.boolean({ invalid_type_error: 'El estado activo debe ser booleano.' }).optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Debes enviar al menos un campo para actualizar.',
  });

const resetPasswordSchema = z.object({
  password: z
    .string({ required_error: 'La nueva contraseña es obligatoria.' })
    .min(6, 'La contraseña debe tener al menos 6 caracteres.')
    .max(128, 'La contraseña es demasiado larga.'),
});

function parseUserId(rawId) {
  const id = Number(rawId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// GET /api/users
router.get('/', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, email, role, active, created_at, updated_at
       FROM users
       ORDER BY id ASC`
    );
    return res.json({ users: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/users
router.post('/', async (req, res, next) => {
  try {
    const parsed = parseWithSchema(createUserSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error, errors: parsed.errors });
    }

    const { name, email, password, role } = parsed.data;
    const existing = await pool.query('SELECT id FROM users WHERE lower(email) = $1', [email]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'Ya existe un usuario registrado con este correo.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password_hash, role, active, updated_at)
       VALUES ($1, $2, $3, $4, TRUE, NOW())
       RETURNING id, name, email, role, active, created_at, updated_at`,
      [name, email, passwordHash, role]
    );

    await recordAuditLog(pool, {
      user: req.user,
      action: 'USER_CREATED',
      entityType: 'user',
      entityId: rows[0].id,
      details: { target_name: rows[0].name, target_email: rows[0].email, role: rows[0].role },
    });

    return res.status(201).json({ user: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/users/:id
router.patch('/:id', async (req, res, next) => {
  try {
    const id = parseUserId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'ID de usuario inválido.' });
    }

    const parsed = parseWithSchema(updateUserSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error, errors: parsed.errors });
    }

    const data = parsed.data;
    if (id === req.user.id) {
      if (data.active === false) {
        return res.status(400).json({ error: 'No puedes desactivar tu propio usuario.' });
      }
      if (data.role && data.role !== 'admin') {
        return res.status(400).json({ error: 'No puedes quitarte el rol de administrador.' });
      }
    }

    const fields = Object.keys(data);
    const setClauses = fields.map((f, idx) => `${f} = $${idx + 1}`);
    setClauses.push('updated_at = NOW()');
    const values = fields.map((f) => data[f]);
    values.push(id);

    const { rows } = await pool.query(
      `UPDATE users SET ${setClauses.join(', ')}
       WHERE id = $${values.length}
       RETURNING id, name, email, role, active, created_at, updated_at`,
      values
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    await recordAuditLog(pool, {
      user: req.user,
      action: 'USER_UPDATED',
      entityType: 'user',
      entityId: id,
      details: { target_email: rows[0].email, changes: data },
    });

    return res.json({ user: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/users/:id/password
router.patch('/:id/password', async (req, res, next) => {
  try {
    const id = parseUserId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'ID de usuario inválido.' });
    }

    const parsed = parseWithSchema(resetPasswordSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error, errors: parsed.errors });
    }

    const passwordHash = await bcrypt.hash(parsed.data.password, 10);
    const { rows } = await pool.query(
      `UPDATE users SET password_hash = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING id, name, email, role, active, created_at, updated_at`,
      [passwordHash, id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado.' });
    }

    await recordAuditLog(pool, {
      user: req.user,
      action: 'USER_PASSWORD_RESET',
      entityType: 'user',
      entityId: id,
      details: { target_email: rows[0].email },
    });

    return res.json({ user: rows[0], message: 'Contraseña actualizada correctamente.' });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
