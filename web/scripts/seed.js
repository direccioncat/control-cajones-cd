// Carga inicial / actualización de bases y cajones desde CSV (upsert).
//   npm run seed -- --bases bases.csv --cajones cajones.csv
// bases.csv:   base,pin                 (la fila COORDINACION es el PIN de Coordinación)
// cajones.csv: id,base,circuito,direccion,lat,lng,horario,activo   (+ barrio, comuna opcionales)
// Acepta separador ',' o ';' y coma decimal en lat/lng. El PIN se guarda hasheado; nunca se imprime.
import fs from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { crearPool, aplicarSchema } from '../src/db.js';
import { parsearCsv } from '../src/csv.js';
import { hashPin } from '../src/pin.js';
import { COORD } from '../src/negocio.js';

const { values } = parseArgs({ options: { bases: { type: 'string' }, cajones: { type: 'string' } } });
if (!values.bases && !values.cajones) {
  console.error('Uso: npm run seed -- --bases bases.csv --cajones cajones.csv  (cualquiera de los dos)');
  process.exit(1);
}

const numero = v => { const n = Number(String(v ?? '').trim().replace(',', '.')); return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null; };
const activo = v => String(v ?? '').trim().toUpperCase() !== 'NO';

const pool = crearPool();
try {
  await aplicarSchema(pool);
  const cli = await pool.connect();
  try {
    await cli.query('BEGIN');
    if (values.bases) {
      const filas = parsearCsv(await fs.readFile(values.bases, 'utf8'));
      let n = 0;
      for (const f of filas) {
        const nombre = String(f.base || '').trim(), pin = String(f.pin || '').trim();
        if (!nombre) continue;
        if (!pin) throw new Error(`La base "${nombre}" no tiene PIN.`);
        await cli.query(
          `INSERT INTO bases (nombre, pin_hash, es_coordinacion) VALUES ($1, $2, $3)
           ON CONFLICT (nombre) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, es_coordinacion = EXCLUDED.es_coordinacion, actualizado = now()`,
          [nombre, await hashPin(pin), nombre.toUpperCase() === COORD]);
        n++;
      }
      console.log(`Bases cargadas/actualizadas: ${n}`);
    }
    if (values.cajones) {
      const filas = parsearCsv(await fs.readFile(values.cajones, 'utf8'));
      let n = 0, sinGps = 0;
      for (const f of filas) {
        const id = String(f.id || '').trim();
        if (!id) continue;
        if (!f.base) throw new Error(`El cajón ${id} no tiene base.`);
        const lat = numero(f.lat), lng = numero(f.lng);
        if (lat === null || lng === null) sinGps++;
        await cli.query(
          `INSERT INTO cajones (id, base, circuito, direccion, barrio, comuna, lat, lng, horario, activo)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (id) DO UPDATE SET base = EXCLUDED.base, circuito = EXCLUDED.circuito, direccion = EXCLUDED.direccion,
             barrio = EXCLUDED.barrio, comuna = EXCLUDED.comuna, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
             horario = EXCLUDED.horario, activo = EXCLUDED.activo, actualizado = now()`,
          [id, f.base.trim(), f.circuito || '', f.direccion || '', f.barrio || null, f.comuna || null, lat, lng, f.horario || '', activo(f.activo)]);
        n++;
      }
      console.log(`Cajones cargados/actualizados: ${n}${sinGps ? ` (${sinGps} sin lat/lng: no van a tener distancia)` : ''}`);
    }
    await cli.query('COMMIT');
  } catch (e) {
    await cli.query('ROLLBACK');
    throw e;
  } finally { cli.release(); }
} catch (e) {
  console.error('Error en la carga:', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
