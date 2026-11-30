const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadEnv } = require('../src/db');

loadEnv();

const BACKUP_DIR = path.join(__dirname, '..', 'backups');
const RETENTION_COUNT = Number(process.env.BACKUP_RETENTION || 14);
const DOCKER_CONTAINER = process.env.PG_DOCKER_CONTAINER || 'restaurante-db';

function formatTimestamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_` +
    `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
  );
}

function runBackup(outDir = BACKUP_DIR) {
  fs.mkdirSync(outDir, { recursive: true });
  const fileName = `restaurante_${formatTimestamp()}.sql`;
  const outFile = path.join(outDir, fileName);

  const dbUrl =
    process.env.DATABASE_URL ||
    'postgresql://restaurante_user:restaurante_pass@127.0.0.1:5433/restaurante';

  // 1. Intentar pg_dump local primero
  let res = spawnSync(
    'pg_dump',
    ['--clean', '--if-exists', '--no-owner', '--no-privileges', dbUrl],
    { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }
  );

  // 2. Respaldo vía contenedor Docker si pg_dump no está instalado en el host
  if (res.error || res.status !== 0) {
    res = spawnSync(
      'docker',
      [
        'exec',
        DOCKER_CONTAINER,
        'pg_dump',
        '-U',
        process.env.PGUSER || 'restaurante_user',
        '-d',
        process.env.PGDATABASE || 'restaurante',
        '--clean',
        '--if-exists',
        '--no-owner',
        '--no-privileges',
      ],
      { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }
    );
  }

  if (res.error || res.status !== 0 || !res.stdout || res.stdout.trim().length === 0) {
    throw new Error(
      `No se pudo generar el respaldo con pg_dump: ${res.stderr || res.error?.message || 'salida vacía'}`
    );
  }

  fs.writeFileSync(outFile, res.stdout, 'utf8');

  // Rotación automática para conservar solo los últimos N respaldos
  const files = fs
    .readdirSync(outDir)
    .filter((f) => f.startsWith('restaurante_') && f.endsWith('.sql'))
    .sort();
  while (files.length > RETENTION_COUNT) {
    const oldest = files.shift();
    fs.unlinkSync(path.join(outDir, oldest));
  }

  return { outFile, bytes: Buffer.byteLength(res.stdout, 'utf8') };
}

if (require.main === module) {
  try {
    const info = runBackup();
    console.log(`Respaldo creado: ${info.outFile} (${info.bytes} bytes)`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = { runBackup };
