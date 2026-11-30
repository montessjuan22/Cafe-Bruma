const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

// Carga simple de .env sin dependencias externas
function loadEnv() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim();
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnv();

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://restaurante_user:restaurante_pass@127.0.0.1:5433/restaurante';

// Pool configurado para soportar > 5 usuarios concurrentes sin problema
const pool = new Pool({
  connectionString: DATABASE_URL,
  max: 25,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  console.error('Error inesperado en el pool de PostgreSQL:', err.message);
});

module.exports = { pool, loadEnv };
