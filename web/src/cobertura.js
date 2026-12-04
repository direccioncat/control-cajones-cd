// Cobertura del día por base (lo que lee la vista de Coordinación) y detalle por cajón.
// Reemplaza la hoja Cobertura + el activador de 15 minutos: se calcula con SQL al pedir el resumen,
// con un caché en memoria corto (CACHE_RESUMEN_S) que el botón "Actualizar" invalida.
import { TIPOS_SERVICE, ordenarBases, fechaEn, horaEn, selloEn, restarDias } from './negocio.js';

const CLAVES = Object.keys(TIPOS_SERVICE);

// Mismas columnas (y en el mismo orden) que la hoja Cobertura.
export const COLS_COBERTURA = ['base', 'cajones', 'controlados_hoy', 'cobertura_pct', 'visitas_hoy', 'libre', 'ocupado_bien',
  'infraccion', 'actas', 'visitas_lejos', 'ultima_visita', 'services_pendientes'].concat(CLAVES.map(k => 'sp_' + k));
// Mismas columnas que la hoja "Cobertura cajones".
export const COLS_COB_CAJONES = ['cajon_id', 'base', 'circuito', 'direccion', 'visitas_hoy', 'visitas_7d',
  'infracciones_7d', 'ocupado_bien_7d', 'libre_7d', 'ultima_visita', 'dias_sin_visita', 'visitas_lejos_7d'];

// Las claves salen de una constante del código (no de la entrada del usuario): es seguro interpolarlas.
const SQL_BASES = `
  WITH cb AS (
    SELECT base, count(*)::int AS cajones FROM cajones WHERE activo GROUP BY base
  ), v AS (
    SELECT base,
      count(DISTINCT cajon_id)::int                       AS controlados_hoy,
      count(*)::int                                       AS visitas_hoy,
      count(*) FILTER (WHERE estado = 'libre')::int        AS libre,
      count(*) FILTER (WHERE estado = 'ocupado_bien')::int AS ocupado_bien,
      count(*) FILTER (WHERE estado = 'infraccion')::int   AS infraccion,
      coalesce(sum(cantidad_actas), 0)::int                AS actas,
      count(*) FILTER (WHERE lejos = 'SI')::int            AS visitas_lejos,
      max(ts_servidor)                                     AS ultima
    FROM visitas WHERE fecha = $1 GROUP BY base
  ), s AS (
    SELECT base, count(*)::int AS services_pendientes,
      ${CLAVES.map(k => `count(*) FILTER (WHERE '${k}' = ANY(tipos_claves))::int AS sp_${k}`).join(',\n      ')}
    FROM servicios WHERE estado = 'Pendiente' GROUP BY base
  )
  SELECT cb.base, cb.cajones,
    coalesce(v.controlados_hoy, 0) AS controlados_hoy, coalesce(v.visitas_hoy, 0) AS visitas_hoy,
    coalesce(v.libre, 0) AS libre, coalesce(v.ocupado_bien, 0) AS ocupado_bien, coalesce(v.infraccion, 0) AS infraccion,
    coalesce(v.actas, 0) AS actas, coalesce(v.visitas_lejos, 0) AS visitas_lejos,
    coalesce(to_char(v.ultima AT TIME ZONE $2, 'HH24:MI'), '') AS ultima_visita,
    coalesce(s.services_pendientes, 0) AS services_pendientes,
    ${CLAVES.map(k => `coalesce(s.sp_${k}, 0) AS sp_${k}`).join(', ')}
  FROM cb LEFT JOIN v USING (base) LEFT JOIN s USING (base)`;

const SQL_CAJONES = `
  SELECT c.id AS cajon_id, c.base, c.circuito, c.direccion,
    count(v.id) FILTER (WHERE v.fecha = $1)::int                                AS visitas_hoy,
    count(v.id) FILTER (WHERE v.fecha >= $2)::int                               AS visitas_7d,
    count(v.id) FILTER (WHERE v.fecha >= $2 AND v.estado = 'infraccion')::int   AS infracciones_7d,
    count(v.id) FILTER (WHERE v.fecha >= $2 AND v.estado = 'ocupado_bien')::int AS ocupado_bien_7d,
    count(v.id) FILTER (WHERE v.fecha >= $2 AND v.estado = 'libre')::int        AS libre_7d,
    max(v.fecha)                                                                AS ultima_visita,
    ($1::date - max(v.fecha))                                                   AS dias,
    count(v.id) FILTER (WHERE v.fecha >= $2 AND v.lejos = 'SI')::int            AS visitas_lejos_7d
  FROM cajones c LEFT JOIN visitas v ON v.cajon_id = c.id
  WHERE c.activo
  GROUP BY c.id, c.base, c.circuito, c.direccion`;

export function crearCobertura(pool, { zonaHoraria, cacheResumenS }) {
  let cache = null;      // { t, res }
  let enCurso = null;    // promesa compartida si dos coordinadores piden a la vez

  async function calcular() {
    const ahora = new Date();
    const hoy = fechaEn(zonaHoraria, ahora);
    const { rows } = await pool.query(SQL_BASES, [hoy, zonaHoraria]);
    const bases = rows
      .map(r => ({ ...r, cobertura_pct: r.cajones ? Math.round(1000 * r.controlados_hoy / r.cajones) / 10 : 0 }))
      .sort((x, y) => ordenarBases(x.base, y.base))
      .map(r => Object.fromEntries(COLS_COBERTURA.map(c => [c, r[c]])));
    return { fecha: hoy, actualizado: horaEn(zonaHoraria, ahora), actualizado_iso: selloEn(zonaHoraria, ahora), bases };
  }

  async function recalcular() {
    if (!enCurso) {
      enCurso = calcular()
        .then(res => { cache = { t: Date.now(), res }; return res; })
        .finally(() => { enCurso = null; });
    }
    return enCurso;
  }

  return {
    /** Lectura para Coordinación: usa el caché si tiene menos de cacheResumenS y es del mismo día. */
    async leer() {
      const fresco = cache && Date.now() - cache.t < cacheResumenS * 1000 && cache.res.fecha === fechaEn(zonaHoraria);
      return fresco ? cache.res : recalcular();
    },
    /** Botón "Actualizar": invalida el caché y recalcula. */
    async recalcular() { cache = null; return recalcular(); },
    invalidar() { cache = null; },

    /** Detalle por cajón (equivale a la hoja "Cobertura cajones"); se usa en la exportación CSV. */
    async porCajon() {
      const hoy = fechaEn(zonaHoraria);
      const { rows } = await pool.query(SQL_CAJONES, [hoy, restarDias(hoy, 6)]);
      return rows
        .sort((a, b) => ordenarBases(a.base, b.base) || String(a.cajon_id).localeCompare(String(b.cajon_id), 'es', { numeric: true }))
        .map(r => ({ ...r, ultima_visita: r.ultima_visita || '', dias_sin_visita: r.dias === null ? 'nunca' : r.dias }));
    }
  };
}
