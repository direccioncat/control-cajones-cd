// Servicio web de Control de cajones C/D: sirve la página (/) y la API JSON (/api/...).
// Las acciones son las mismas que despachar_() de la versión Apps Script.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { config as configBase } from './config.js';
import {
  COORD, ESTADOS, TIPOS_SERVICE, MAX_COMENT_SERVICE, MAX_OBSERVACION,
  cuitValido, distanciaM, ordenarBases, fechaEn
} from './negocio.js';
import { verificarPin, crearCachePin } from './pin.js';
import { crearLimiteFallos } from './limites.js';
import { crearCobertura, COLS_COB_CAJONES } from './cobertura.js';
import { armarCsv } from './csv.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const PUBLICO = path.join(aqui, '..', 'public');

export const COLS_VISITAS = ['ts_servidor', 'fecha', 'ts_celular', 'uuid', 'base', 'cuit', 'cajon_id',
  'estado', 'cantidad_actas', 'observacion', 'lat', 'lng', 'precision_m', 'distancia_m', 'lejos'];
export const COLS_SERVICIOS = ['ts_servidor', 'fecha', 'ts_celular', 'uuid', 'base', 'cuit', 'cajon_id', 'direccion',
  'tipos', 'comentario', 'lat', 'lng', 'precision_m', 'distancia_m', 'lejos', 'estado'];

/** Error de negocio: viaja al celular como { ok:false, error } con el código HTTP indicado. */
class ErrorApi extends Error {
  constructor(status, mensaje) { super(mensaje); this.status = status; }
}
const falla = (status, mensaje) => { throw new ErrorApi(status, mensaje); };

const texto = (v, max) => String(v ?? '').slice(0, max);
const numeroOpc = v => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function crearApp({ pool, config = configBase }) {
  const cfg = config;
  const cachePin = crearCachePin();
  const fallosPin = crearLimiteFallos({ max: cfg.pinFallosMax, ventanaMs: cfg.pinFallosVentanaMin * 60000 });
  const cobertura = crearCobertura(pool, cfg);
  const hoy = () => fechaEn(cfg.zonaHoraria);

  /* ---------- Lecturas ---------- */

  async function listarBases() {
    const { rows } = await pool.query('SELECT nombre FROM bases WHERE NOT es_coordinacion');
    return rows.map(r => r.nombre).sort(ordenarBases);
  }

  /** Valida base + PIN. Devuelve { nombre, es_coordinacion } o corta con 401 (y suma un fallo a la IP). */
  async function autenticar(base, pin, ip) {
    if (fallosPin.bloqueado(ip)) falla(429, 'Demasiados intentos con PIN incorrecto. Esperá unos minutos.');
    base = texto(base, 100); pin = texto(pin, 100);
    if (base && pin) {
      const { rows } = await pool.query('SELECT nombre, pin_hash, es_coordinacion FROM bases WHERE nombre = $1', [base]);
      const b = rows[0];
      if (b && (cachePin.tiene(b.nombre, pin, b.pin_hash) || await verificarPin(pin, b.pin_hash))) {
        cachePin.poner(b.nombre, pin, b.pin_hash);
        return { nombre: b.nombre, es_coordinacion: b.es_coordinacion || b.nombre === COORD };
      }
    }
    fallosPin.fallo(ip);
    falla(401, 'Base o PIN incorrecto');
  }

  async function cajonesDeBase(base) {
    const { rows } = await pool.query(
      `SELECT id, circuito, direccion, lat, lng, horario FROM cajones WHERE base = $1 AND activo ORDER BY id`, [base]);
    return rows.map(c => ({ id: c.id, circuito: c.circuito, direccion: c.direccion, lat: Number(c.lat), lng: Number(c.lng), horario: c.horario }));
  }

  async function cajonDeBase(base, id) {
    const { rows } = await pool.query(
      'SELECT id, direccion, lat, lng FROM cajones WHERE base = $1 AND id = $2 AND activo', [base, id]);
    return rows[0];
  }

  /** Cajones ya controlados hoy en la base (lo ven todos los equipos de la base). Gana la última visita. */
  async function visitasDeHoy(base) {
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (cajon_id) cajon_id, estado, to_char(ts_servidor AT TIME ZONE $3, 'HH24:MI') AS hora
         FROM visitas WHERE fecha = $1 AND base = $2 ORDER BY cajon_id, ts_servidor DESC, id DESC`,
      [hoy(), base, cfg.zonaHoraria]);
    return Object.fromEntries(rows.map(r => [r.cajon_id, { estado: r.estado, hora: r.hora }]));
  }

  /** Cajones de la base con al menos un service Pendiente (de cualquier fecha) → cantidad de pedidos. */
  async function servicesPendientes(base) {
    const { rows } = await pool.query(
      `SELECT cajon_id, count(*)::int AS n FROM servicios WHERE base = $1 AND estado = 'Pendiente' GROUP BY cajon_id`, [base]);
    return Object.fromEntries(rows.map(r => [r.cajon_id, r.n]));
  }

  /* ---------- Escrituras ---------- */

  /** Validaciones comunes de registrar y service: uuid, cajón, CUIT, cajón de la base y distancia. */
  async function comunes(p, base) {
    const uuid = texto(p.uuid, 100).trim(), cajonId = texto(p.cajon_id, 100).trim();
    if (!uuid || !cajonId) falla(400, 'faltan datos');
    const cuit = String(p.cuit ?? '').replace(/\D/g, '');
    if (!cuitValido(cuit)) falla(400, 'CUIT invalido');
    return { uuid, cajonId, cuit };
  }
  function ubicacion(p, caj) {
    const lat = numeroOpc(p.lat), lng = numeroOpc(p.lng);
    const hayGps = lat !== null && lng !== null && lat !== 0 && lng !== 0;
    const dist = hayGps && Number.isFinite(caj.lat) && Number.isFinite(caj.lng) ? Math.round(distanciaM(lat, lng, caj.lat, caj.lng)) : null;
    return {
      lat: hayGps ? lat : null, lng: hayGps ? lng : null, precision: numeroOpc(p.precision_m) || null,
      dist, lejos: dist === null ? 'sin GPS' : (dist > cfg.distLejosM ? 'SI' : 'no')
    };
  }

  async function registrar(p, base) {
    if (!ESTADOS.includes(p.estado)) falla(400, 'estado invalido');
    const { uuid, cajonId, cuit } = await comunes(p, base);
    const cant = parseInt(p.cantidad_actas, 10);
    if (p.estado === 'infraccion' && !(cant >= 1 && cant <= 50)) falla(400, 'falta la cantidad de actas');
    const caj = await cajonDeBase(base, cajonId);
    if (!caj) falla(400, 'el cajon no es de esta base');
    const u = ubicacion(p, caj);
    // ON CONFLICT: el celular puede reintentar un envío que ya había llegado → no se duplica.
    const { rowCount } = await pool.query(
      `INSERT INTO visitas (fecha, ts_celular, uuid, base, cuit, cajon_id, estado, cantidad_actas, observacion,
                            lat, lng, precision_m, distancia_m, lejos)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (uuid) DO NOTHING`,
      [hoy(), texto(p.ts_celular, 40), uuid, base, cuit, cajonId, p.estado, p.estado === 'infraccion' ? cant : null,
        texto(p.observacion, MAX_OBSERVACION), u.lat, u.lng, u.precision, u.dist, u.lejos]);
    if (!rowCount) return { ok: true, duplicado: true };
    cobertura.invalidar();
    return { ok: true, distancia_m: u.dist };
  }

  async function service(p, base) {
    const { uuid, cajonId, cuit } = await comunes(p, base);
    // tipos llega como array (JSON) o como texto "a,b".
    let tipos = Array.isArray(p.tipos) ? p.tipos : String(p.tipos ?? '').split(',');
    tipos = tipos.map(t => String(t).trim()).filter(Boolean);
    if (!tipos.length) falla(400, 'elegi al menos un tipo de service');
    if (tipos.some(t => !Object.hasOwn(TIPOS_SERVICE, t))) falla(400, 'tipo de service invalido');
    tipos = Object.keys(TIPOS_SERVICE).filter(k => tipos.includes(k)); // orden fijo y sin repetidos
    const coment = String(p.comentario ?? '').trim();
    if (coment.length > MAX_COMENT_SERVICE) falla(400, `el comentario supera ${MAX_COMENT_SERVICE} caracteres`);
    if (tipos.includes('otro') && !coment) falla(400, 'con "Otro" el comentario es obligatorio');
    const caj = await cajonDeBase(base, cajonId);
    if (!caj) falla(400, 'el cajon no es de esta base');
    const u = ubicacion(p, caj);
    const { rowCount } = await pool.query(
      `INSERT INTO servicios (fecha, ts_celular, uuid, base, cuit, cajon_id, direccion, tipos, tipos_claves, comentario,
                              lat, lng, precision_m, distancia_m, lejos)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (uuid) DO NOTHING`,
      [hoy(), texto(p.ts_celular, 40), uuid, base, cuit, cajonId, caj.direccion,
        tipos.map(t => TIPOS_SERVICE[t]).join(', '), tipos, coment, u.lat, u.lng, u.precision, u.dist, u.lejos]);
    if (!rowCount) return { ok: true, duplicado: true };
    cobertura.invalidar();
    return { ok: true, distancia_m: u.dist };
  }

  /** Coordinación marca un service como Resuelto (o lo vuelve a Pendiente). En la planilla esto se hacía a mano. */
  async function serviceEstado(p) {
    const estado = p.estado === 'Resuelto' ? 'Resuelto' : (p.estado === 'Pendiente' ? 'Pendiente' : null);
    if (!estado) falla(400, 'estado invalido');
    const { rowCount } = await pool.query(
      `UPDATE servicios SET estado = $2, resuelto_ts = CASE WHEN $2 = 'Resuelto' THEN now() END WHERE uuid = $1`,
      [texto(p.uuid, 100), estado]);
    if (!rowCount) falla(404, 'no existe ese service');
    cobertura.invalidar();
    return { ok: true };
  }

  /** Equivale a despachar_(): misma lógica de permisos. */
  async function despachar(accion, p, ip) {
    if (accion === 'bases') return { ok: true, bases: await listarBases() };
    const b = await autenticar(p.base, p.pin, ip);
    if (b.es_coordinacion) {
      if (accion === 'resumen') return { ok: true, resumen: await cobertura.leer() };
      if (accion === 'recalcular') return { ok: true, resumen: await cobertura.recalcular() };
      if (accion === 'service_estado') return serviceEstado(p);
      falla(403, 'accion no permitida'); // Coordinación no registra ni pide service
    }
    if (accion === 'cajones') {
      const [cajones, hoyB, services] = await Promise.all([cajonesDeBase(b.nombre), visitasDeHoy(b.nombre), servicesPendientes(b.nombre)]);
      return { ok: true, cajones, hoy: hoyB, services };
    }
    if (accion === 'hoy') {
      const [hoyB, services] = await Promise.all([visitasDeHoy(b.nombre), servicesPendientes(b.nombre)]);
      return { ok: true, hoy: hoyB, services };
    }
    if (accion === 'registrar') return registrar(p, b.nombre);
    if (accion === 'service') return service(p, b.nombre);
    if (accion === 'resumen' || accion === 'recalcular' || accion === 'service_estado') falla(403, 'accion no permitida');
    falla(404, 'accion desconocida');
  }

  /* ---------- Exportaciones CSV (solo Coordinación) ---------- */

  const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
  async function exportar(tipo, q) {
    const desde = FECHA_RE.test(q.desde || '') ? q.desde : '1900-01-01';
    const hasta = FECHA_RE.test(q.hasta || '') ? q.hasta : '9999-12-31';
    const tsTxt = `to_char(ts_servidor AT TIME ZONE $3, 'YYYY-MM-DD HH24:MI:SS') AS ts_servidor`;
    if (tipo === 'visitas') {
      const { rows } = await pool.query(
        `SELECT ${tsTxt}, ${COLS_VISITAS.slice(1).join(', ')} FROM visitas
          WHERE fecha BETWEEN $1 AND $2 ORDER BY ts_servidor, id`, [desde, hasta, cfg.zonaHoraria]);
      return [COLS_VISITAS, rows];
    }
    if (tipo === 'servicios') {
      const { rows } = await pool.query(
        `SELECT ${tsTxt}, ${COLS_SERVICIOS.slice(1).join(', ')} FROM servicios
          WHERE fecha BETWEEN $1 AND $2 ORDER BY ts_servidor, id`, [desde, hasta, cfg.zonaHoraria]);
      return [COLS_SERVICIOS, rows];
    }
    if (tipo === 'cobertura_cajones') return [COLS_COB_CAJONES, await cobertura.porCajon()];
    return null;
  }

  /* ---------- Express ---------- */

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy);

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // Los estilos van en un <style> en la página y hay algunos style="" → 'unsafe-inline' solo para estilos.
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(process.env.NODE_ENV === 'production' ? { upgradeInsecureRequests: [] } : {})
      }
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'no-referrer' }
  }));
  app.use((req, res, next) => {
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
    next();
  });
  if (cfg.logPedidos) {
    app.use((req, res, next) => {
      const t = Date.now();
      // Solo método, ruta (sin query) y código: el PIN nunca se loguea.
      res.on('finish', () => console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - t}ms`));
      next();
    });
  }

  app.get('/favicon.ico', (req, res) => res.status(204).end());

  app.get('/salud', async (req, res) => {
    try { await pool.query('SELECT 1'); res.json({ ok: true }); }
    catch { res.status(503).json({ ok: false }); }
  });

  const limiteApi = rateLimit({
    windowMs: 60000, limit: cfg.apiPorMinuto, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { ok: false, error: 'Demasiados pedidos. Esperá un minuto.' }
  });
  const limiteRegistros = rateLimit({
    windowMs: 60000, limit: cfg.registrosPorMinuto, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { ok: false, error: 'Demasiados registros seguidos. Esperá un minuto.' }
  });
  app.use('/api', limiteApi, (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.use('/api', express.json({ limit: '16kb' }), express.urlencoded({ extended: false, limit: '4kb' }));

  const ACCIONES = new Set(['bases', 'cajones', 'hoy', 'registrar', 'service', 'resumen', 'recalcular', 'service_estado']);
  const manejar = accionDe => async (req, res, next) => {
    const accion = accionDe(req);
    if (!ACCIONES.has(accion)) return res.status(404).json({ ok: false, error: 'accion desconocida' });
    try {
      res.json(await despachar(accion, req.method === 'GET' ? {} : (req.body || {}), req.ip));
    } catch (e) { next(e); }
  };
  app.get('/api/bases', manejar(() => 'bases'));
  app.post('/api/registrar', limiteRegistros, manejar(() => 'registrar'));
  app.post('/api/service', limiteRegistros, manejar(() => 'service'));
  app.post('/api/:accion', manejar(req => req.params.accion));

  // Exportación: GET con cabecera X-Pin (para curl / Power Query) o POST con { pin } en el cuerpo (botón de la página).
  const exportarCsv = async (req, res, next) => {
    try {
      const pin = req.method === 'GET' ? req.get('X-Pin') : req.body?.pin;
      const b = await autenticar(req.get('X-Base') || req.body?.base || COORD, pin, req.ip);
      if (!b.es_coordinacion) falla(403, 'accion no permitida');
      const q = { ...req.query, ...(req.method === 'POST' ? req.body : {}) };
      const r = await exportar(req.params.tipo, q);
      if (!r) falla(404, 'exportacion desconocida');
      const sep = q.sep === ',' ? ',' : ';';
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${req.params.tipo}_${hoy()}.csv"`);
      res.send(armarCsv(r[0], r[1], sep));
    } catch (e) { next(e); }
  };
  app.get('/api/export/:tipo.csv', exportarCsv);
  app.post('/api/export/:tipo.csv', exportarCsv);

  app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'accion desconocida' }));

  app.use(express.static(PUBLICO, {
    index: 'index.html',
    setHeaders: (res, ruta) => { if (ruta.endsWith('.html') || ruta.endsWith('.js')) res.setHeader('Cache-Control', 'no-cache'); }
  }));

  // Errores: los de negocio van tal cual; el resto se loguea y al celular le llega un mensaje genérico.
  app.use((err, req, res, next) => {
    if (err instanceof ErrorApi) return res.status(err.status).json({ ok: false, error: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ ok: false, error: 'pedido demasiado grande' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ ok: false, error: 'json invalido' });
    console.error(`[error] ${req.method} ${req.path}:`, err.message);
    res.status(500).json({ ok: false, error: 'error interno' });
  });

  app.locals.reiniciarLimites = () => { fallosPin.vaciar(); cachePin.vaciar(); cobertura.invalidar(); };
  return app;
}
