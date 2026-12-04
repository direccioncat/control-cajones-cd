// Reglas de negocio portadas tal cual de Código.js (Apps Script).

export const COORD = 'COORDINACION'; // la "base" de Coordinación: ve el resumen, no registra
export const ESTADOS = ['libre', 'ocupado_bien', 'infraccion'];
export const MAX_COMENT_SERVICE = 200;
export const MAX_OBSERVACION = 300;

/* Tipos de service: clave que manda la página → texto que queda guardado (como en la planilla). */
export const TIPOS_SERVICE = {
  demarcacion: 'Demarcación o pintura borrada',
  cartel: 'Cartel faltante o dañado',
  obstruccion: 'Obstrucción fija',
  ubicacion: 'Cajón inexistente o mal ubicado en el mapa',
  otro: 'Otro'
};

/** CUIT: 11 números con dígito verificador (módulo 11). */
export function cuitValido(c) {
  if (!/^\d{11}$/.test(c)) return false;
  const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let s = 0;
  for (let i = 0; i < 10; i++) s += Number(c[i]) * w[i];
  let v = 11 - (s % 11);
  if (v === 11) v = 0;
  if (v === 10) return false;
  return v === Number(c[10]);
}

/** Distancia en metros entre dos puntos (haversine). */
export function distanciaM(a1, o1, a2, o2) {
  const R = 6371000, r = Math.PI / 180;
  const dA = (a2 - a1) * r, dO = (o2 - o1) * r;
  const x = Math.sin(dA / 2) ** 2 + Math.cos(a1 * r) * Math.cos(a2 * r) * Math.sin(dO / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/** Número al final del nombre de la base ("Base de Despliegue 12" → 12). Sin número va al final. */
export function numBase(b) {
  const m = /(\d+)\s*$/.exec(String(b));
  return m ? Number(m[1]) : 999;
}
export const ordenarBases = (x, y) => numBase(x) - numBase(y) || String(x).localeCompare(String(y), 'es');

/** Fecha yyyy-MM-dd en la zona horaria pedida. */
export function fechaEn(tz, d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
/** Hora HH:mm en la zona horaria pedida. */
export function horaEn(tz, d = new Date()) {
  return new Intl.DateTimeFormat('es-AR', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
}
/** yyyy-MM-dd HH:mm:ss en la zona horaria pedida. */
export function selloEn(tz, d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
/** Resta días a una fecha yyyy-MM-dd (aritmética de calendario, sin zona horaria). */
export function restarDias(fecha, dias) {
  const d = new Date(fecha + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - dias);
  return d.toISOString().slice(0, 10);
}
