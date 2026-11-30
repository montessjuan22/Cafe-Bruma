const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { pool } = require('../db');
const { signToken, requireAuth } = require('../middleware/auth');
const { parseWithSchema } = require('../middleware/validate');

const router = express.Router();

const loginSchema = z.object({
  email: z
    .string({ required_error: 'Debes ingresar correo y contraseña.' })
    .trim()
    .min(1, 'Debes ingresar correo y contraseña.')
    .email('Ingresa un correo electrónico válido.')
    .transform((v) => v.toLowerCase()),
  password: z
    .string({ required_error: 'Debes ingresar correo y contraseña.' })
    .min(1, 'Debes ingresar correo y contraseña.'),
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.LOGIN_RATE_LIMIT_MAX) || 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Demasiados intentos de inicio de sesión. Intenta nuevamente en unos minutos.',
  },
});

// POST /api/auth/login
router.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const parsed = parseWithSchema(loginSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    const { email, password } = parsed.data;
    const { rows } = await pool.query(
      'SELECT id, name, email, password_hash, role, active FROM users WHERE lower(email) = $1',
      [email]
    );

    const user = rows[0];
    if (!user || !user.active) {
      return res.status(401).json({ error: 'Credenciales inválidas.' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Credenciales inválidas.' });
    }

    const safeUser = { id: user.id, name: user.name, email: user.email, role: user.role };
    const token = signToken(safeUser);
    return res.json({ token, user: safeUser });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/register — Registro público cerrado (solo el admin crea usuarios en /api/users)
router.post('/register', (_req, res) => {
  return res.status(403).json({
    error: 'El registro público está deshabilitado. Solo un administrador puede crear usuarios.',
  });
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, name, email, role, active, created_at FROM users WHERE id = $1 AND active = TRUE',
      [req.user.id]
    );
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Usuario no encontrado o inactivo.' });
    }
    return res.json({ user: rows[0] });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
