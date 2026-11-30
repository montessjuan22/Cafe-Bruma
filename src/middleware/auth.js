const jwt = require('jsonwebtoken');
const { loadEnv } = require('../db');

loadEnv();

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || !secret.trim()) {
    throw new Error(
      'Falta JWT_SECRET en el archivo .env o en las variables de entorno. La aplicación no puede iniciar sin un secreto JWT.'
    );
  }
  return secret.trim();
}

// Falla de inmediato al cargar el módulo si falta JWT_SECRET
const JWT_SECRET = getJwtSecret();

/**
 * Crea un JWT firmado para el usuario autenticado.
 */
function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role },
    JWT_SECRET,
    { expiresIn: '12h' }
  );
}

/**
 * Extrae y verifica un JWT desde header Bearer o token explícito (para SSE).
 */
function verifyTokenFromRequest(req, allowQueryToken = false) {
  const authHeader = req.headers.authorization || '';
  let token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  if (!token && allowQueryToken && typeof req.query?.token === 'string') {
    token = req.query.token.trim() || null;
  }
  return token;
}

/**
 * Middleware que valida el token Bearer en Authorization.
 */
function requireAuth(req, res, next) {
  const token = verifyTokenFromRequest(req, false);

  if (!token) {
    return res.status(401).json({
      error: 'No autenticado. Inicia sesión para acceder al sistema.',
    });
  }

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    return next();
  } catch {
    return res.status(401).json({
      error: 'Sesión inválida o expirada. Vuelve a iniciar sesión.',
    });
  }
}

/**
 * Middleware de autenticación para EventSource (acepta Bearer o query ?token=).
 */
function requireAuthSse(req, res, next) {
  const token = verifyTokenFromRequest(req, true);
  if (!token) {
    return res.status(401).json({
      error: 'No autenticado para suscripción en tiempo real.',
    });
  }
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    return next();
  } catch {
    return res.status(401).json({
      error: 'Sesión inválida o expirada.',
    });
  }
}

/**
 * Middleware para acciones exclusivas de administrador.
 */
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({
      error: 'Acceso denegado. Esta acción requiere rol de administrador.',
    });
  }
  return next();
}

module.exports = { signToken, requireAuth, requireAuthSse, requireAdmin, getJwtSecret };
