/**
 * Control de cajones de carga y descarga — backend de la prueba piloto.
 * Va pegado en el editor de Apps Script de una planilla de Google (Extensiones → Apps Script).
 *
 * Hojas que usa (las crea `configurar()`):
 *   Cajones   → id, base, circuito, direccion, lat, lng, horario, activo
 *   Bases     → base, pin
 *   Visitas   → una fila por cajón controlado
 *   Servicios → pedidos de service de un cajón (demarcación, cartel, etc.); "estado" se cambia a mano
 *   Cobertura → resumen por cajón (lo arma `actualizarCobertura()`)
 *
 * La página del agente puede servirse de dos formas:
 *   a) desde este mismo Apps Script (doGet sin parámetros devuelve index.html);
 *   b) desde GitHub Pages u otro hosting estático, llamando a esta URL como API.
 */

const TZ = 'America/Argentina/Buenos_Aires';
const DIST_LEJOS_M = 80; // más lejos que esto, la visita queda marcada
const ESTADOS = ['libre', 'ocupado_bien', 'infraccion'];
const COORD = 'COORDINACION'; // fila de la hoja Bases con el PIN de Coordinación (no es una base con cajones)

/* Tipos de service: clave que manda la página → texto que queda en la planilla (sin comas, se guardan separados por ", "). */
const TIPOS_SERVICE = {
  demarcacion: 'Demarcación o pintura borrada',
  cartel: 'Cartel faltante o dañado',
  obstruccion: 'Obstrucción fija',
  ubicacion: 'Cajón inexistente o mal ubicado en el mapa',
  otro: 'Otro'
};
const MAX_COMENT_SERVICE = 200;

const COLS_SERVICIOS = [
  'ts_servidor', 'fecha', 'ts_celular', 'uuid', 'base', 'cuit', 'cajon_id', 'direccion',
  'tipos', 'comentario', 'lat', 'lng', 'precision_m', 'distancia_m', 'lejos', 'estado'
];

const COLS_VISITAS = [
  'ts_servidor', 'fecha', 'ts_celular', 'uuid', 'base', 'cuit', 'cajon_id',
  'estado', 'cantidad_actas', 'observacion', 'lat', 'lng', 'precision_m', 'distancia_m', 'lejos'
];

/* ---------- Entrada HTTP ---------- */

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!p.action) {
    return HtmlService.createHtmlOutputFromFile('index')
      .setTitle('Control de cajones C/D')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  return json_(despachar_(p.action, p));
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents || '{}'); } catch (err) { return json_({ ok: false, error: 'json invalido' }); }
  return json_(despachar_(body.action, body));
}

/** También se llama desde la página cuando corre dentro de Apps Script (google.script.run). */
function api(action, params) {
  return despachar_(action, params || {});
}

function despachar_(action, p) {
  try {
    if (action === 'bases') return { ok: true, bases: listarBases_() };
    if (!pinValido_(p.base, p.pin)) return { ok: false, error: 'Base o PIN incorrecto' };
    if (String(p.base) === COORD) {
      if (action === 'resumen') return leerResumen_();
      if (action === 'recalcular') return recalcularSeguro_();
      return { ok: false, error: 'accion no permitida' };
    }
    if (action === 'cajones') return { ok: true, cajones: cajonesDeBase_(p.base), hoy: visitasDeHoy_(p.base), services: servicesPendientes_(p.base) };
    if (action === 'hoy') return { ok: true, hoy: visitasDeHoy_(p.base), services: servicesPendientes_(p.base) };
    if (action === 'registrar') return registrar_(p);
    if (action === 'service') return service_(p);
    return { ok: false, error: 'accion desconocida' };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- Lectura ---------- */

function hoja_(nombre) {
  const h = SpreadsheetApp.getActive().getSheetByName(nombre);
  if (!h) throw new Error('Falta la hoja ' + nombre + '. Corré configurar().');
  return h;
}

function filas_(nombre) {
  const v = hoja_(nombre).getDataRange().getValues();
  const cab = v.shift().map(String);
  return v.filter(r => r.join('') !== '').map(r => {
    const o = {};
    cab.forEach((c, i) => (o[c] = r[i]));
    return o;
  });
}

function listarBases_() {
  return filas_('Bases').map(b => String(b.base)).filter(b => b && b !== COORD);
}

function pinValido_(base, pin) {
  if (!base || !pin) return false;
  return filas_('Bases').some(b => String(b.base) === String(base) && String(b.pin) === String(pin));
}

function cajonesDeBase_(base) {
  return filas_('Cajones')
    .filter(c => String(c.base) === String(base) && String(c.activo).toUpperCase() !== 'NO')
    .map(c => ({
      id: String(c.id), circuito: String(c.circuito || ''), direccion: String(c.direccion || ''),
      lat: Number(c.lat), lng: Number(c.lng), horario: String(c.horario || '')
    }));
}

function hoyStr_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

/** Cajones ya controlados hoy en la base (lo ven todos los equipos de la base). */
function visitasDeHoy_(base) {
  const hoy = hoyStr_();
  const out = {};
  filas_('Visitas').forEach(v => {
    const f = v.fecha instanceof Date ? Utilities.formatDate(v.fecha, TZ, 'yyyy-MM-dd') : String(v.fecha);
    if (f === hoy && String(v.base) === String(base)) {
      const hora = v.ts_servidor instanceof Date ? Utilities.formatDate(v.ts_servidor, TZ, 'HH:mm') : '';
      out[String(v.cajon_id)] = { estado: String(v.estado), hora: hora };
    }
  });
  return out;
}

/** Hoja Servicios; si no existe la crea con sus encabezados (así no depende de haber corrido configurar()). */
function hojaServicios_() {
  const ss = SpreadsheetApp.getActive();
  let h = ss.getSheetByName('Servicios');
  if (!h) h = ss.insertSheet('Servicios');
  if (h.getLastRow() === 0) {
    h.appendRow(COLS_SERVICIOS);
    h.setFrozenRows(1);
    h.getRange(1, 1, 1, COLS_SERVICIOS.length).setFontWeight('bold');
    h.getRange('A:A').setNumberFormat('yyyy-mm-dd hh:mm:ss');
    h.getRange('B:B').setNumberFormat('@');
  }
  return h;
}

function servicePendiente_(s) {
  const e = String(s.estado || '').trim().toLowerCase();
  return e === '' || e === 'pendiente';
}

/** Cajones de la base con al menos un service Pendiente (de cualquier fecha) → cantidad de pedidos. */
function servicesPendientes_(base) {
  const out = {};
  if (!SpreadsheetApp.getActive().getSheetByName('Servicios')) return out;
  filas_('Servicios').forEach(s => {
    if (String(s.base) !== String(base) || !servicePendiente_(s)) return;
    const id = String(s.cajon_id);
    out[id] = (out[id] || 0) + 1;
  });
  return out;
}

/* ---------- Escritura ---------- */

function registrar_(p) {
  if (ESTADOS.indexOf(p.estado) < 0) return { ok: false, error: 'estado invalido' };
  if (!p.uuid || !p.cajon_id) return { ok: false, error: 'faltan datos' };
  const cuit = String(p.cuit || '').replace(/\D/g, '');
  if (!cuitValido_(cuit)) return { ok: false, error: 'CUIT invalido' };
  const cant = parseInt(p.cantidad_actas, 10);
  if (p.estado === 'infraccion' && !(cant >= 1 && cant <= 50)) return { ok: false, error: 'falta la cantidad de actas' };

  const caj = cajonesDeBase_(p.base).filter(c => c.id === String(p.cajon_id))[0];
  if (!caj) return { ok: false, error: 'el cajon no es de esta base' };

  const lat = Number(p.lat), lng = Number(p.lng);
  const dist = (isFinite(lat) && isFinite(lng) && lat && lng) ? Math.round(distanciaM_(lat, lng, caj.lat, caj.lng)) : '';

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const h = hoja_('Visitas');
    // Evita duplicados cuando el celular reintenta un envío que ya había llegado.
    const ult = h.getLastRow();
    if (ult > 1) {
      const desde = Math.max(2, ult - 500);
      const uuids = h.getRange(desde, 4, ult - desde + 1, 1).getValues().map(r => String(r[0]));
      if (uuids.indexOf(String(p.uuid)) >= 0) return { ok: true, duplicado: true };
    }
    const ahora = new Date();
    h.appendRow([
      ahora, hoyStr_(), String(p.ts_celular || ''), String(p.uuid), String(p.base),
      cuit, String(p.cajon_id), p.estado,
      p.estado === 'infraccion' ? cant : '', String(p.observacion || '').slice(0, 300),
      isFinite(lat) ? lat : '', isFinite(lng) ? lng : '', Number(p.precision_m) || '',
      dist, dist === '' ? 'sin GPS' : (dist > DIST_LEJOS_M ? 'SI' : 'no')
    ]);
  } finally {
    lock.releaseLock();
  }
  return { ok: true, distancia_m: dist };
}

/** Pedido de service de un cajón. Valida igual que registrar_ (base+PIN ya validados en despachar_, CUIT acá). */
function service_(p) {
  if (String(p.base) === COORD) return { ok: false, error: 'accion no permitida' };
  if (!p.uuid || !p.cajon_id) return { ok: false, error: 'faltan datos' };
  const cuit = String(p.cuit || '').replace(/\D/g, '');
  if (!cuitValido_(cuit)) return { ok: false, error: 'CUIT invalido' };

  // tipos llega como array (google.script.run / JSON) o como texto "a,b" (GET).
  let tipos = Array.isArray(p.tipos) ? p.tipos : String(p.tipos || '').split(',');
  tipos = tipos.map(t => String(t).trim()).filter(Boolean);
  if (!tipos.length) return { ok: false, error: 'elegi al menos un tipo de service' };
  if (tipos.some(t => !TIPOS_SERVICE.hasOwnProperty(t))) return { ok: false, error: 'tipo de service invalido' };
  tipos = Object.keys(TIPOS_SERVICE).filter(k => tipos.indexOf(k) >= 0); // orden fijo y sin repetidos
  const coment = String(p.comentario || '').trim();
  if (coment.length > MAX_COMENT_SERVICE) return { ok: false, error: 'el comentario supera ' + MAX_COMENT_SERVICE + ' caracteres' };
  if (tipos.indexOf('otro') >= 0 && !coment) return { ok: false, error: 'con "Otro" el comentario es obligatorio' };

  const caj = cajonesDeBase_(p.base).filter(c => c.id === String(p.cajon_id))[0];
  if (!caj) return { ok: false, error: 'el cajon no es de esta base' };

  const lat = Number(p.lat), lng = Number(p.lng);
  const dist = (isFinite(lat) && isFinite(lng) && lat && lng) ? Math.round(distanciaM_(lat, lng, caj.lat, caj.lng)) : '';

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const h = hojaServicios_();
    // Sin duplicados: el celular puede reintentar un envío que ya había llegado.
    const ult = h.getLastRow();
    if (ult > 1) {
      const uuids = h.getRange(2, 4, ult - 1, 1).getValues().map(r => String(r[0]));
      if (uuids.indexOf(String(p.uuid)) >= 0) return { ok: true, duplicado: true };
    }
    h.appendRow([
      new Date(), hoyStr_(), String(p.ts_celular || ''), String(p.uuid), String(p.base),
      cuit, String(p.cajon_id), caj.direccion,
      tipos.map(t => TIPOS_SERVICE[t]).join(', '), coment,
      (isFinite(lat) && lat) ? lat : '', (isFinite(lng) && lng) ? lng : '', Number(p.precision_m) || '',
      dist, dist === '' ? 'sin GPS' : (dist > DIST_LEJOS_M ? 'SI' : 'no'), 'Pendiente'
    ]);
  } finally {
    lock.releaseLock();
  }
  return { ok: true, distancia_m: dist };
}

/** CUIT: 11 números con dígito verificador (módulo 11). */
function cuitValido_(c) {
  if (!/^\d{11}$/.test(c)) return false;
  const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let s = 0;
  for (let i = 0; i < 10; i++) s += Number(c[i]) * w[i];
  let v = 11 - (s % 11);
  if (v === 11) v = 0;
  if (v === 10) return false;
  return v === Number(c[10]);
}

function distanciaM_(a1, o1, a2, o2) {
  const R = 6371000, r = Math.PI / 180;
  const dA = (a2 - a1) * r, dO = (o2 - o1) * r;
  const x = Math.sin(dA / 2) ** 2 + Math.cos(a1 * r) * Math.cos(a2 * r) * Math.sin(dO / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/* ---------- Puesta en marcha y resumen ---------- */

const COLS_COBERTURA = ['base', 'cajones', 'controlados_hoy', 'cobertura_pct', 'visitas_hoy', 'libre', 'ocupado_bien',
  'infraccion', 'actas', 'visitas_lejos', 'ultima_visita',
  // services pendientes (de cualquier fecha): total y por tipo. Van al final para no correr las columnas anteriores.
  'services_pendientes'].concat(Object.keys(TIPOS_SERVICE).map(k => 'sp_' + k));
const COLS_COB_CAJONES = ['cajon_id', 'base', 'circuito', 'direccion', 'visitas_hoy', 'visitas_7d',
  'infracciones_7d', 'ocupado_bien_7d', 'libre_7d', 'ultima_visita', 'dias_sin_visita', 'visitas_lejos_7d'];

/** Correr una vez desde el editor: crea las hojas que falten con sus encabezados. */
function configurar() {
  const ss = SpreadsheetApp.getActive();
  const def = {
    Cajones: ['id', 'base', 'circuito', 'direccion', 'lat', 'lng', 'horario', 'activo'],
    Bases: ['base', 'pin'],
    Visitas: COLS_VISITAS,
    Servicios: COLS_SERVICIOS,
    Cobertura: COLS_COBERTURA,
    'Cobertura cajones': COLS_COB_CAJONES
  };
  Object.keys(def).forEach(n => {
    let h = ss.getSheetByName(n);
    if (!h) h = ss.insertSheet(n);
    if (h.getLastRow() === 0) {
      h.appendRow(def[n]);
      h.setFrozenRows(1);
      h.getRange(1, 1, 1, def[n].length).setFontWeight('bold');
    }
  });
  hoja_('Visitas').getRange('A:A').setNumberFormat('yyyy-mm-dd hh:mm:ss');
  hoja_('Visitas').getRange('B:B').setNumberFormat('@');
  hoja_('Servicios').getRange('A:A').setNumberFormat('yyyy-mm-dd hh:mm:ss');
  hoja_('Servicios').getRange('B:B').setNumberFormat('@');
}

/* ---------- Coordinación: resumen del día por base ---------- */

function fechaStr_(v) {
  return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v);
}

function numBase_(b) {
  const m = /(\d+)\s*$/.exec(b);
  return m ? Number(m[1]) : 999;
}

/**
 * Recalcula y guarda:
 *  - hoja Cobertura: totales del día por base (lo que lee la vista de Coordinación);
 *  - hoja "Cobertura cajones": detalle por cajón (hoy y últimos 7 días).
 * Lo corre un activador cada 15 minutos y el botón "Actualizar" de Coordinación.
 */
function actualizarCobertura() {
  const ss = SpreadsheetApp.getActive();
  const ahora = new Date();
  const hoy = hoyStr_();
  const hace7 = Utilities.formatDate(new Date(Date.now() - 6 * 864e5), TZ, 'yyyy-MM-dd');
  const caj = filas_('Cajones').filter(c => String(c.activo).toUpperCase() !== 'NO');
  const visitas = filas_('Visitas');

  const porBase = {};
  caj.forEach(c => {
    const b = String(c.base);
    if (!porBase[b]) porBase[b] = { cajones: 0, ids: {}, visitas: 0, libre: 0, ocupado_bien: 0, infraccion: 0, actas: 0, lejos: 0, ultima: null, sp: 0, spTipo: {} };
    porBase[b].cajones++;
  });
  const acc = {};
  caj.forEach(c => (acc[String(c.id)] = { hoy: 0, v7: 0, inf: 0, bien: 0, libre: 0, lejos: 0, ult: '' }));

  visitas.forEach(v => {
    const f = fechaStr_(v.fecha);
    const a = acc[String(v.cajon_id)];
    if (a) {
      if (f > a.ult) a.ult = f;
      if (f >= hace7) {
        a.v7++;
        if (v.estado === 'infraccion') a.inf++;
        if (v.estado === 'ocupado_bien') a.bien++;
        if (v.estado === 'libre') a.libre++;
        if (String(v.lejos) === 'SI') a.lejos++;
      }
      if (f === hoy) a.hoy++;
    }
    if (f !== hoy) return;
    const b = porBase[String(v.base)];
    if (!b) return;
    b.visitas++;
    b.ids[String(v.cajon_id)] = 1;
    if (b[v.estado] !== undefined) b[v.estado]++;
    b.actas += Number(v.cantidad_actas) || 0;
    if (String(v.lejos) === 'SI') b.lejos++;
    const t = v.ts_servidor instanceof Date ? v.ts_servidor : null;
    if (t && (!b.ultima || t > b.ultima)) b.ultima = t;
  });

  // Services pendientes de cualquier fecha, por base y por tipo.
  const textoAClave = {};
  Object.keys(TIPOS_SERVICE).forEach(k => (textoAClave[TIPOS_SERVICE[k]] = k));
  hojaServicios_();
  filas_('Servicios').forEach(s => {
    const b = porBase[String(s.base)];
    if (!b || !servicePendiente_(s)) return;
    b.sp++;
    String(s.tipos || '').split(', ').forEach(t => {
      const k = textoAClave[t.trim()];
      if (k) b.spTipo[k] = (b.spTipo[k] || 0) + 1;
    });
  });

  const bases = Object.keys(porBase).sort((x, y) => numBase_(x) - numBase_(y) || x.localeCompare(y));
  const filasBase = bases.map(k => {
    const b = porBase[k], ctrl = Object.keys(b.ids).length;
    return [k, b.cajones, ctrl, b.cajones ? Math.round(1000 * ctrl / b.cajones) / 10 : 0, b.visitas,
      b.libre, b.ocupado_bien, b.infraccion, b.actas, b.lejos,
      b.ultima ? Utilities.formatDate(b.ultima, TZ, 'HH:mm') : '',
      b.sp].concat(Object.keys(TIPOS_SERVICE).map(t => b.spTipo[t] || 0));
  });

  const h = hoja_('Cobertura');
  h.clearContents();
  h.getRange(1, 1, 1, COLS_COBERTURA.length).setValues([COLS_COBERTURA]).setFontWeight('bold');
  if (filasBase.length) h.getRange(2, 1, filasBase.length, COLS_COBERTURA.length).setValues(filasBase);
  const sello = Utilities.formatDate(ahora, TZ, 'yyyy-MM-dd HH:mm:ss');
  h.getRange(1, COLS_COBERTURA.length + 2, 1, 2).setValues([['actualizado', sello]]);

  let hc = ss.getSheetByName('Cobertura cajones');
  if (!hc) hc = ss.insertSheet('Cobertura cajones');
  hc.clearContents();
  hc.getRange(1, 1, 1, COLS_COB_CAJONES.length).setValues([COLS_COB_CAJONES]).setFontWeight('bold');
  const dHoy = new Date(hoy + 'T00:00:00');
  const filasCaj = caj.map(c => {
    const a = acc[String(c.id)];
    const dias = a.ult ? Math.round((dHoy - new Date(a.ult + 'T00:00:00')) / 864e5) : 'nunca';
    return [c.id, c.base, c.circuito, c.direccion, a.hoy, a.v7, a.inf, a.bien, a.libre, a.ult || '', dias, a.lejos];
  });
  if (filasCaj.length) hc.getRange(2, 1, filasCaj.length, COLS_COB_CAJONES.length).setValues(filasCaj);

  const res = {
    fecha: hoy, actualizado: Utilities.formatDate(ahora, TZ, 'HH:mm'), actualizado_iso: sello,
    bases: filasBase.map(r => { const o = {}; COLS_COBERTURA.forEach((c, i) => (o[c] = r[i])); return o; })
  };
  const txt = JSON.stringify(res);
  CacheService.getScriptCache().put('resumen', txt, 21600);
  PropertiesService.getScriptProperties().setProperty('resumen', txt);
  return res;
}

/** Lectura liviana para la vista de Coordinación: caché → propiedad guardada → recalcular. */
function leerResumen_() {
  const txt = CacheService.getScriptCache().get('resumen') || PropertiesService.getScriptProperties().getProperty('resumen');
  let res = txt ? JSON.parse(txt) : null;
  if (!res || res.fecha !== hoyStr_()) res = recalcularSeguro_().resumen;
  return { ok: true, resumen: res };
}

/** Recalcula a pedido, pero no más de una vez por minuto ni dos a la vez. */
function recalcularSeguro_() {
  const cache = CacheService.getScriptCache();
  const guardado = () => {
    const t = cache.get('resumen') || PropertiesService.getScriptProperties().getProperty('resumen');
    return t ? JSON.parse(t) : null;
  };
  if (cache.get('recalc_reciente')) {
    const r = guardado();
    if (r && r.fecha === hoyStr_()) return { ok: true, resumen: r, aviso: 'recien_actualizado' };
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: true, resumen: guardado(), aviso: 'ocupado' };
  try {
    const res = actualizarCobertura();
    cache.put('recalc_reciente', '1', 60);
    return { ok: true, resumen: res };
  } finally {
    lock.releaseLock();
  }
}

