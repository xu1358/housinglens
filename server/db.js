const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

let pool;

function getPool() {
  if (!pool) {
    const { DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD, DB_SSLROOTCERT } = process.env;
    if (!DB_HOST || !DB_NAME || !DB_USER || !DB_PASSWORD || !DB_SSLROOTCERT) {
      throw new Error('Set DB_HOST, DB_NAME, DB_USER, DB_PASSWORD, and DB_SSLROOTCERT in the root .env');
    }

    pool = new Pool({
      host: DB_HOST,
      port: Number(DB_PORT ?? 5432),
      database: DB_NAME,
      user: DB_USER,
      password: DB_PASSWORD,
      ssl: {
        ca: fs.readFileSync(path.resolve(__dirname, '..', DB_SSLROOTCERT), 'utf8'),
        rejectUnauthorized: true,
      },
    });
    pool.on('error', (error) => console.error('PostgreSQL idle client error', error));
  }
  return pool;
}

module.exports = { getPool };
