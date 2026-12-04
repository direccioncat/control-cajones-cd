// Pruebas de la API contra un Postgres real (base descartable).
//   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/cajones_test npm test
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { crearPool, aplicarSchema } from '../src/db.js';
import { crearApp } from '../src/app.js';
import { hashPin } from '../src/pin.js';
import { config } from '../src/config.js';
import { cuitValido, fechaEn } from '../src/negocio.js';

const URL_DB = process.env.TEST_DATABASE_URL || 'postgres://postgres@127.0.0.1:55432/cajones_test';
const B1 = 'Base de Despliegue 1', B7 = 'Base de Despliegue 7', B12 = 'Base de Despliegue 12';
const PIN1 = '1234', PIN7 = '7777', PIN12 = '1212', PINC = '9090';
// Cajón A1 en el Obelisco; un punto a ~30 m y otro a ~1 km.
const OBELISCO = { lat: -34.6037, lng: -58.3816 };
const CERCA = { lat: -34.60345, lng: -58.3816 };
const LEJOS = { lat: -34.6127, lng: -58.3816 };

/** Arma un CUIT válido a partir de 10 dígitos (calcula el verificador). */
function cuit(diez) {
  const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let s = 0; for (let i = 0; i < 10; i++) s += Number(diez[i]) * w[i];
  let v = 11 - (s % 11); if (v === 11) v = 0;
  return diez + v;
}
const CUIT = cuit('2012345678');

let pool, srv, url, uuidN = 0;
const nuevoUuid = () => `test-${Date.now()}-${++uuidN}`;

async function pedir(ruta, cuerpo, { metodo, cabeceras = {}, crudo = false } = {}) {
  const r = await fetch(url + ruta, {
    method: metodo || (cuerpo === undefined ? 'GET' : 'POST'),
    headers: { ...(cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...cabeceras },
    body: cuerpo === undefined ? undefined : (typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo))
  });
  return { status: r.status, cab: r.headers, cuerpo: crudo ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(await r.arrayBuffer()) : await r.json() };
}
const api = (accion, p) => pedir('/api/' + accion, p);
const visita = (extra = {}) => ({ base: B1, pin: PIN1, cuit: CUIT, cajon_id: 'A1', estado: 'libre', uuid: nuevoUuid(), ...CERCA, precision_m: 12, ts_celular: new Date().toISOString(), ...extra });
const pedidoService = (extra = {}) => ({ base: B1, pin: PIN1, cuit: CUIT, cajon_id: 'A1', tipos: ['cartel'], comentario: '', uuid: nuevoUuid(), ...CERCA, ...extra });

async function cargarDatos() {
  await pool.query('DROP TABLE IF EXISTS visitas, servicios, cajones, bases CASCADE');
  await aplicarSchema(pool);
  for (const [n, p, c] of [[B1, PIN1, false], [B7, PIN7, false], [B12, PIN12, false], ['COORDINACION', PINC, true]])
    await pool.query('INSERT INTO bases (nombre, pin_hash, es_coordinacion) VALUES ($1,$2,$3)', [n, await hashPin(p), c]);
  const caj = [
    ['A1', B1, '1', 'Av. Corrientes 1000', OBELISCO.lat, OBELISCO.lng, 'Lun a Vie 7 a 10', true],
    ['A2', B1, '2', 'Florida 500', -34.6010, -58.3750, 'Lun a Vie 20 a 8', true],
    ['A3', B1, '2', 'Lavalle 800', -34.6020, -58.3770, '', false], // inactivo
    ['S1', B7, '1', 'Av. Rivadavia 6000', -34.6280, -58.4380, '', true],
    ['N1', B12, '1', 'Av. Triunvirato 4000', -34.5800, -58.4800, '', true]
  ];
  for (const c of caj)
    await pool.query('INSERT INTO cajones (id, base, circuito, direccion, lat, lng, horario, activo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', c);
}

before(async () => {
  pool = crearPool(URL_DB);
  await cargarDatos();
  const app = crearApp({ pool, config: { ...config, pinFallosMax: 5, apiPorMinuto: 10000, registrosPorMinuto: 10000 } });
  srv = app.listen(0);
  await new Promise(r => srv.once('listening', r));
  url = `http://127.0.0.1:${srv.address().port}`;
  app.locals.reiniciar = app.locals.reiniciarLimites;
  globalThis.__app = app;
});
after(async () => { srv?.close(); await pool?.end(); });

describe('salud y bases', () => {
  test('GET /salud responde ok', async () => {
    const r = await pedir('/salud');
    assert.equal(r.status, 200); assert.equal(r.cuerpo.ok, true);
  });
  test('bases: lista sin Coordinación, ordenada por número', async () => {
    const r = await api('bases');
    assert.deepEqual(r.cuerpo, { ok: true, bases: [B1, B7, B12] });
  });
  test('la página se sirve en / con CSP y sin rastros de Apps Script', async () => {
    const r = await pedir('/', undefined, { crudo: true });
    assert.equal(r.status, 200);
    assert.match(r.cuerpo, /Control de cajones C\/D/);
    assert.doesNotMatch(r.cuerpo, /google\.script/);
    assert.match(r.cab.get('content-security-policy'), /script-src 'self'/);
    assert.equal(r.cab.get('x-powered-by'), null);
  });
});

describe('ingreso (PIN)', () => {
  test('PIN correcto devuelve los cajones activos de la base', async () => {
    const r = await api('cajones', { base: B1, pin: PIN1 });
    assert.equal(r.status, 200);
    assert.deepEqual(r.cuerpo.cajones.map(c => c.id), ['A1', 'A2']);
    assert.deepEqual(r.cuerpo.hoy, {});
  });
  test('PIN incorrecto → 401, sin filtrar el PIN en la respuesta', async () => {
    const r = await api('cajones', { base: B1, pin: '0000' });
    assert.equal(r.status, 401);
    assert.deepEqual(r.cuerpo, { ok: false, error: 'Base o PIN incorrecto' });
    __app.locals.reiniciar();
  });
  test('base inexistente o sin PIN → 401', async () => {
    assert.equal((await api('cajones', { base: 'Base X', pin: PIN1 })).status, 401);
    assert.equal((await api('cajones', { base: B1 })).status, 401);
    __app.locals.reiniciar();
  });
  test('PIN de otra base no sirve', async () => {
    assert.equal((await api('cajones', { base: B1, pin: PIN7 })).status, 401);
    __app.locals.reiniciar();
  });
  test('demasiados PIN incorrectos desde la misma IP → 429, aunque después pruebe el correcto', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await api('cajones', { base: B1, pin: 'x' + i })).status, 401);
    const r = await api('cajones', { base: B1, pin: PIN1 });
    assert.equal(r.status, 429);
    assert.match(r.cuerpo.error, /Demasiados intentos/);
    __app.locals.reiniciar();
    assert.equal((await api('cajones', { base: B1, pin: PIN1 })).status, 200);
  });
  test('acción desconocida → 404', async () => {
    assert.equal((await api('borrar_todo', { base: B1, pin: PIN1 })).status, 404);
  });
});

describe('CUIT', () => {
  test('dígito verificador', () => {
    assert.equal(cuitValido(CUIT), true);
    assert.equal(cuitValido('20123456780'), CUIT === '20123456780');
    assert.equal(cuitValido('2012345678'), false);
    assert.equal(cuitValido('abc'), false);
    assert.equal(cuitValido(cuit('2733333333')), true);
  });
  test('registrar con CUIT inválido → 400', async () => {
    const malo = CUIT.slice(0, 10) + ((Number(CUIT[10]) + 1) % 10);
    const r = await api('registrar', visita({ cuit: malo }));
    assert.equal(r.status, 400); assert.equal(r.cuerpo.error, 'CUIT invalido');
  });
  test('CUIT con guiones se acepta y se guarda sin guiones', async () => {
    const u = nuevoUuid();
    const r = await api('registrar', visita({ uuid: u, cuit: `${CUIT.slice(0, 2)}-${CUIT.slice(2, 10)}-${CUIT[10]}` }));
    assert.equal(r.cuerpo.ok, true);
    const { rows } = await pool.query('SELECT cuit FROM visitas WHERE uuid = $1', [u]);
    assert.equal(rows[0].cuit, CUIT);
  });
});

describe('registrar visita', () => {
  test('estado inválido → 400', async () => {
    const r = await api('registrar', visita({ estado: 'roto' }));
    assert.equal(r.status, 400); assert.equal(r.cuerpo.error, 'estado invalido');
  });
  test('faltan uuid o cajón → 400', async () => {
    assert.equal((await api('registrar', visita({ uuid: '' }))).cuerpo.error, 'faltan datos');
    assert.equal((await api('registrar', visita({ cajon_id: '' }))).cuerpo.error, 'faltan datos');
  });
  test('infracción: actas obligatorias entre 1 y 50', async () => {
    for (const cant of ['', 0, 51, 'x'])
      assert.equal((await api('registrar', visita({ estado: 'infraccion', cantidad_actas: cant }))).cuerpo.error, 'falta la cantidad de actas');
    const u = nuevoUuid();
    assert.equal((await api('registrar', visita({ uuid: u, cajon_id: 'A2', estado: 'infraccion', cantidad_actas: 3, lat: -34.6010, lng: -58.3750 }))).cuerpo.ok, true);
    assert.equal((await api('registrar', visita({ estado: 'infraccion', cantidad_actas: 50 }))).cuerpo.ok, true);
    const { rows } = await pool.query('SELECT cantidad_actas FROM visitas WHERE uuid = $1', [u]);
    assert.equal(rows[0].cantidad_actas, 3);
  });
  test('libre / cargando bien no guardan actas aunque vengan', async () => {
    const u = nuevoUuid();
    await api('registrar', visita({ uuid: u, estado: 'ocupado_bien', cantidad_actas: 7 }));
    const { rows } = await pool.query('SELECT cantidad_actas, estado FROM visitas WHERE uuid = $1', [u]);
    assert.deepEqual(rows[0], { cantidad_actas: null, estado: 'ocupado_bien' });
  });
  test('distancia y marca de lejos (>80 m), y "sin GPS"', async () => {
    const casos = [[CERCA, 'no'], [LEJOS, 'SI'], [{ lat: '', lng: '' }, 'sin GPS']];
    for (const [pos, esperado] of casos) {
      const u = nuevoUuid();
      const r = await api('registrar', visita({ uuid: u, ...pos }));
      assert.equal(r.cuerpo.ok, true);
      const { rows } = await pool.query('SELECT lejos, distancia_m FROM visitas WHERE uuid = $1', [u]);
      assert.equal(rows[0].lejos, esperado);
      if (esperado === 'no') assert.ok(rows[0].distancia_m <= 80);
      if (esperado === 'SI') assert.ok(rows[0].distancia_m > 900 && rows[0].distancia_m < 1100);
      if (esperado === 'sin GPS') assert.equal(rows[0].distancia_m, null);
    }
  });
  test('idempotente: el mismo uuid no se duplica', async () => {
    const v = visita();
    assert.equal((await api('registrar', v)).cuerpo.duplicado, undefined);
    assert.deepEqual((await api('registrar', v)).cuerpo, { ok: true, duplicado: true });
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM visitas WHERE uuid = $1', [v.uuid]);
    assert.equal(rows[0].n, 1);
  });
  test('cajón de otra base o inactivo → 400', async () => {
    assert.equal((await api('registrar', visita({ cajon_id: 'S1' }))).cuerpo.error, 'el cajon no es de esta base');
    assert.equal((await api('registrar', visita({ cajon_id: 'A3' }))).cuerpo.error, 'el cajon no es de esta base');
  });
  test('"hoy" muestra la última visita del día por cajón con hora HH:mm', async () => {
    await api('registrar', visita({ estado: 'infraccion', cantidad_actas: 2 }));
    const r = await api('hoy', { base: B1, pin: PIN1 });
    assert.equal(r.cuerpo.hoy.A1.estado, 'infraccion');
    assert.match(r.cuerpo.hoy.A1.hora, /^\d{2}:\d{2}$/);
    assert.ok(r.cuerpo.hoy.A2);
    // Otra base no ve las visitas de B1.
    assert.deepEqual((await api('hoy', { base: B7, pin: PIN7 })).cuerpo.hoy, {});
  });
  test('la fecha se guarda en hora de Buenos Aires', async () => {
    const { rows } = await pool.query('SELECT DISTINCT fecha FROM visitas');
    assert.deepEqual(rows.map(r => r.fecha), [fechaEn('America/Argentina/Buenos_Aires')]);
  });
});

describe('pedir service', () => {
  test('sin tipos → 400', async () => {
    assert.equal((await api('service', pedidoService({ tipos: [] }))).cuerpo.error, 'elegi al menos un tipo de service');
  });
  test('tipo inválido → 400', async () => {
    assert.equal((await api('service', pedidoService({ tipos: ['cartel', 'grafiti'] }))).cuerpo.error, 'tipo de service invalido');
  });
  test('"Otro" sin comentario → 400', async () => {
    assert.equal((await api('service', pedidoService({ tipos: ['otro'], comentario: '   ' }))).cuerpo.error, 'con "Otro" el comentario es obligatorio');
  });
  test('comentario de más de 200 → 400; 200 justos se acepta', async () => {
    assert.equal((await api('service', pedidoService({ comentario: 'x'.repeat(201) }))).cuerpo.error, 'el comentario supera 200 caracteres');
    assert.equal((await api('service', pedidoService({ comentario: 'x'.repeat(200) }))).cuerpo.ok, true);
  });
  test('CUIT inválido, faltan datos y cajón ajeno → 400', async () => {
    assert.equal((await api('service', pedidoService({ cuit: '20111111111' }))).cuerpo.error, 'CUIT invalido');
    assert.equal((await api('service', pedidoService({ uuid: '' }))).cuerpo.error, 'faltan datos');
    assert.equal((await api('service', pedidoService({ cajon_id: 'N1' }))).cuerpo.error, 'el cajon no es de esta base');
  });
  test('ok: tipos en orden fijo y sin repetir, texto legible, estado Pendiente', async () => {
    const u = nuevoUuid();
    const r = await api('service', pedidoService({ uuid: u, tipos: 'otro,demarcacion,demarcacion', comentario: 'Poste caído', ...LEJOS }));
    assert.equal(r.cuerpo.ok, true);
    const { rows } = await pool.query('SELECT tipos, tipos_claves, estado, lejos, direccion FROM servicios WHERE uuid = $1', [u]);
    assert.deepEqual(rows[0], { tipos: 'Demarcación o pintura borrada, Otro', tipos_claves: ['demarcacion', 'otro'], estado: 'Pendiente', lejos: 'SI', direccion: 'Av. Corrientes 1000' });
  });
  test('idempotente por uuid', async () => {
    const p = pedidoService();
    await api('service', p);
    assert.deepEqual((await api('service', p)).cuerpo, { ok: true, duplicado: true });
  });
  test('los services pendientes aparecen al entrar (por cajón)', async () => {
    const r = await api('cajones', { base: B1, pin: PIN1 });
    assert.equal(r.cuerpo.services.A1, 3); // 200 justos + Otro/demarcación + idempotente
  });
});

describe('Coordinación vs base', () => {
  const C = { base: 'COORDINACION', pin: PINC };
  test('Coordinación no registra ni pide service ni ve cajones', async () => {
    for (const acc of ['registrar', 'service', 'cajones', 'hoy']) {
      const r = await api(acc, { ...visita(), ...pedidoService(), ...C });
      assert.equal(r.status, 403, acc); assert.equal(r.cuerpo.error, 'accion no permitida');
    }
  });
  test('una base no ve el resumen ni recalcula', async () => {
    for (const acc of ['resumen', 'recalcular', 'service_estado'])
      assert.equal((await api(acc, { base: B1, pin: PIN1 })).status, 403, acc);
  });
  test('PIN de una base no entra como Coordinación', async () => {
    assert.equal((await api('resumen', { base: 'COORDINACION', pin: PIN1 })).status, 401);
    __app.locals.reiniciar();
  });
});

describe('resumen (cobertura)', () => {
  const C = { base: 'COORDINACION', pin: PINC };
  test('métricas por base iguales a las de la hoja Cobertura', async () => {
    const r = await api('resumen', C);
    assert.equal(r.status, 200);
    const res = r.cuerpo.resumen;
    assert.equal(res.fecha, fechaEn('America/Argentina/Buenos_Aires'));
    assert.match(res.actualizado, /^\d{2}:\d{2}$/);
    assert.deepEqual(res.bases.map(b => b.base), [B1, B7, B12]);
    const b1 = res.bases[0];
    const { rows: [v] } = await pool.query(`SELECT count(*)::int n, count(DISTINCT cajon_id)::int d,
        count(*) FILTER (WHERE estado='libre')::int l, count(*) FILTER (WHERE estado='ocupado_bien')::int o,
        count(*) FILTER (WHERE estado='infraccion')::int x, sum(cantidad_actas)::int a, count(*) FILTER (WHERE lejos='SI')::int lej
      FROM visitas WHERE base = $1`, [B1]);
    assert.equal(b1.cajones, 2);               // A3 está inactivo
    assert.equal(b1.controlados_hoy, 2);
    assert.equal(b1.cobertura_pct, 100);
    assert.equal(b1.visitas_hoy, v.n);
    assert.equal(b1.libre, v.l); assert.equal(b1.ocupado_bien, v.o); assert.equal(b1.infraccion, v.x);
    assert.equal(b1.actas, v.a); assert.equal(b1.actas, 3 + 50 + 2);
    assert.equal(b1.visitas_lejos, v.lej);
    assert.match(b1.ultima_visita, /^\d{2}:\d{2}$/);
    assert.equal(b1.services_pendientes, 3);
    assert.equal(b1.sp_cartel, 2); assert.equal(b1.sp_demarcacion, 1); assert.equal(b1.sp_otro, 1); assert.equal(b1.sp_ubicacion, 0);
    const b7 = res.bases[1];
    assert.deepEqual([b7.cajones, b7.controlados_hoy, b7.cobertura_pct, b7.ultima_visita], [1, 0, 0, '']);
  });
  test('cobertura con decimales (1 de 3 = 33,3 %)', async () => {
    await pool.query(`INSERT INTO cajones (id, base, direccion, lat, lng) VALUES ('S2', $1, 'x', -34.62, -58.43), ('S3', $1, 'y', -34.62, -58.44)`, [B7]);
    await api('registrar', { ...visita({ cajon_id: 'S1', lat: -34.6280, lng: -58.4380 }), base: B7, pin: PIN7 });
    const r = await api('recalcular', C);
    const b7 = r.cuerpo.resumen.bases.find(b => b.base === B7);
    assert.equal(b7.cobertura_pct, 33.3);
  });
  test('resumen usa el caché y "recalcular" lo invalida', async () => {
    const a = (await api('resumen', C)).cuerpo.resumen;
    // Cambio por fuera de la API (como hacer UPDATE a mano): el caché no se entera…
    await pool.query(`UPDATE servicios SET estado = 'Resuelto' WHERE base = $1`, [B1]);
    const b = (await api('resumen', C)).cuerpo.resumen;
    assert.equal(b.bases[0].services_pendientes, a.bases[0].services_pendientes);
    assert.equal(b.actualizado_iso, a.actualizado_iso);
    // …hasta que Coordinación toca Actualizar.
    const c = (await api('recalcular', C)).cuerpo.resumen;
    assert.equal(c.bases[0].services_pendientes, 0);
    await pool.query(`UPDATE servicios SET estado = 'Pendiente' WHERE base = $1`, [B1]);
    await api('recalcular', C);
  });
  test('Coordinación marca un service como Resuelto', async () => {
    const { rows: [s] } = await pool.query(`SELECT uuid FROM servicios WHERE base = $1 LIMIT 1`, [B1]);
    assert.equal((await api('service_estado', { ...C, uuid: s.uuid, estado: 'Resuelto' })).cuerpo.ok, true);
    assert.equal((await api('service_estado', { ...C, uuid: 'no-existe', estado: 'Resuelto' })).status, 404);
    assert.equal((await api('service_estado', { ...C, uuid: s.uuid, estado: 'Cualquiera' })).status, 400);
    const r = await api('resumen', C);
    assert.equal(r.cuerpo.resumen.bases[0].services_pendientes, 2);
    assert.equal((await api('hoy', { base: B1, pin: PIN1 })).cuerpo.services.A1, 2);
  });
});

describe('exportación CSV', () => {
  test('sin PIN o con PIN de base → rechazado', async () => {
    assert.equal((await pedir('/api/export/visitas.csv', undefined, { crudo: true })).status, 401);
    assert.equal((await pedir('/api/export/visitas.csv', { base: B1, pin: PIN1 }, { crudo: true })).status, 403);
    __app.locals.reiniciar();
  });
  test('GET con cabecera X-Pin: visitas.csv con BOM, encabezados de la hoja y separador ;', async () => {
    const r = await pedir('/api/export/visitas.csv', undefined, { cabeceras: { 'X-Pin': PINC }, crudo: true });
    assert.equal(r.status, 200);
    assert.match(r.cab.get('content-type'), /text\/csv/);
    assert.match(r.cab.get('content-disposition'), /attachment; filename="visitas_\d{4}-\d{2}-\d{2}\.csv"/);
    assert.equal(r.cuerpo.charCodeAt(0), 0xFEFF);
    const lineas = r.cuerpo.slice(1).trim().split('\r\n');
    assert.equal(lineas[0], 'ts_servidor;fecha;ts_celular;uuid;base;cuit;cajon_id;estado;cantidad_actas;observacion;lat;lng;precision_m;distancia_m;lejos');
    const { rows: [{ n }] } = await pool.query('SELECT count(*)::int n FROM visitas');
    assert.equal(lineas.length - 1, n);
  });
  test('POST con PIN en el cuerpo: servicios.csv; fórmulas neutralizadas', async () => {
    await api('service', pedidoService({ tipos: ['otro'], comentario: '=HYPERLINK("http://x")' }));
    const r = await pedir('/api/export/servicios.csv', { pin: PINC, sep: ',' }, { crudo: true });
    assert.equal(r.status, 200);
    const lineas = r.cuerpo.slice(1).trim().split('\r\n');
    assert.ok(lineas[0].startsWith('ts_servidor,fecha,ts_celular,uuid,base,cuit,cajon_id,direccion,tipos,comentario'));
    assert.ok(lineas[0].endsWith(',estado'));
    assert.ok(r.cuerpo.includes(`"'=HYPERLINK(""http://x"")"`));
    assert.ok(!r.cuerpo.includes(',=HYPERLINK'));
  });
  test('cobertura por cajón', async () => {
    const r = await pedir('/api/export/cobertura_cajones.csv', { pin: PINC }, { crudo: true });
    assert.equal(r.status, 200);
    const lineas = r.cuerpo.slice(1).trim().split('\r\n');
    assert.equal(lineas[0], 'cajon_id;base;circuito;direccion;visitas_hoy;visitas_7d;infracciones_7d;ocupado_bien_7d;libre_7d;ultima_visita;dias_sin_visita;visitas_lejos_7d');
    assert.ok(lineas.some(l => l.startsWith('N1;') && l.includes(';nunca;')));
  });
  test('filtro desde/hasta', async () => {
    const r = await pedir('/api/export/visitas.csv?desde=2000-01-01&hasta=2000-12-31', undefined, { cabeceras: { 'X-Pin': PINC }, crudo: true });
    assert.equal(r.cuerpo.slice(1).trim().split('\r\n').length, 1);
  });
});

describe('límites', () => {
  test('cuerpo demasiado grande → 413', async () => {
    const r = await api('registrar', visita({ observacion: 'x'.repeat(20000) }));
    assert.equal(r.status, 413);
  });
  test('JSON roto → 400', async () => {
    const r = await pedir('/api/registrar', '{roto', {});
    assert.equal(r.status, 400);
  });
  test('rate limit de registros por IP', async () => {
    const app = crearApp({ pool, config: { ...config, registrosPorMinuto: 3, apiPorMinuto: 1000 } });
    const s = app.listen(0); await new Promise(r => s.once('listening', r));
    const u = `http://127.0.0.1:${s.address().port}/api/registrar`;
    const est = [];
    for (let i = 0; i < 4; i++)
      est.push((await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(visita()) })).status);
    s.close();
    assert.deepEqual(est, [200, 200, 200, 429]);
  });
});
