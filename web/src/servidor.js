// Arranque: aplica el esquema (idempotente) y levanta el servicio.
import { config } from './config.js';
import { crearPool, aplicarSchema } from './db.js';
import { crearApp } from './app.js';

const pool = crearPool();

async function arrancar() {
  // Postgres puede tardar en estar listo cuando arranca todo el Compose: reintentamos un rato.
  for (let i = 1; ; i++) {
    try { await aplicarSchema(pool); break; }
    catch (e) {
      if (i >= 30) throw e;
      console.log(`Esperando la base de datos (${e.code || e.message})…`);
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  const app = crearApp({ pool, config });
  const srv = app.listen(config.port, () => console.log(`Control de cajones escuchando en :${config.port} (zona ${config.zonaHoraria})`));
  const apagar = () => { srv.close(() => pool.end().then(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGTERM', apagar);
  process.on('SIGINT', apagar);
}

arrancar().catch(e => { console.error('No se pudo arrancar:', e.message); process.exit(1); });
