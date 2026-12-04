import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { config } from './config.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));
export const RUTA_SCHEMA = path.join(aqui, '..', 'db', 'schema.sql');

// Las columnas "date" se devuelven como texto yyyy-MM-dd (sin corrimientos de zona horaria).
pg.types.setTypeParser(1082, v => v);

export function crearPool(url = config.databaseUrl) {
  return new pg.Pool({ connectionString: url, max: 10 });
}

/** Aplica db/schema.sql (idempotente). */
export async function aplicarSchema(pool) {
  const sql = await fs.readFile(RUTA_SCHEMA, 'utf8');
  await pool.query(sql);
}
