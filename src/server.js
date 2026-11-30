const path = require('path');
const express = require('express');
const compression = require('compression');
const helmet = require('helmet');
const { pool, loadEnv } = require('./db');
const { getJwtSecret } = require('./middleware/auth');
const { runMigrations } = require('./migrate');
const { seedDatabase } = require('./seed');
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const productRoutes = require('./routes/products');
const orderRoutes = require('./routes/orders');
const tableRoutes = require('./routes/tables');
const modifierRoutes = require('./routes/modifiers');
const categoryRoutes = require('./routes/categories');
const ingredientRoutes = require('./routes/ingredients');
const cashRegisterRoutes = require('./routes/cashRegister');
const reportRoutes = require('./routes/reports');

loadEnv();
getJwtSecret();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);
app.use(
  compression({
    filter: (req, res) => {
      if (req.headers.accept === 'text/event-stream' || req.path === '/api/orders/stream') {
        return false;
      }
      return compression.filter(req, res);
    },
  })
);
app.use(express.json({ limit: '1mb' }));

// Health check para verificar conexión con PostgreSQL 'restaurante'
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    return res.json({ status: 'ok', database: 'restaurante', currency: 'COP' });
  } catch (err) {
    return res.status(503).json({ status: 'error', error: err.message });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/products', productRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/tables', tableRoutes);
app.use('/api/modifiers', modifierRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/ingredients', ingredientRoutes);
app.use('/api/cash-register', cashRegisterRoutes);
app.use('/api/reports', reportRoutes);

// Manejo explícito de rutas /api no encontradas
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Endpoint no encontrado.' });
});

// Archivos estáticos del frontend
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));

app.get('*', (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

// Manejador centralizado de errores
app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'JSON malformado en la solicitud.' });
  }
  console.error('Error del servidor:', err);
  return res.status(500).json({ error: 'Error interno del servidor.' });
});

async function start() {
  getJwtSecret();
  await runMigrations();
  await seedDatabase();
  const server = app.listen(PORT, () => {
    console.log(`Café Bruma POS corriendo en http://localhost:${PORT} (BD: restaurante)`);
  });
  return server;
}

if (require.main === module) {
  start().catch((err) => {
    console.error('No se pudo iniciar el servidor:', err.message || err);
    process.exit(1);
  });
}

module.exports = { app, start };
