// PIN de las bases: se guardan con scrypt (node:crypto). Nunca se loguean ni se devuelven.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const N = 16384, R = 8, P = 1, LARGO = 32;

export async function hashPin(pin) {
  const sal = crypto.randomBytes(16);
  const h = await scrypt(String(pin), sal, LARGO, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${sal.toString('base64')}$${h.toString('base64')}`;
}

export async function verificarPin(pin, guardado) {
  const partes = String(guardado || '').split('$');
  if (partes.length !== 6 || partes[0] !== 'scrypt') return false;
  const [, n, r, p, sal, hash] = partes;
  const esperado = Buffer.from(hash, 'base64');
  const h = await scrypt(String(pin), Buffer.from(sal, 'base64'), esperado.length, { N: +n, r: +r, p: +p });
  return h.length === esperado.length && crypto.timingSafeEqual(h, esperado);
}

/**
 * Caché corto de PIN ya verificados, para no correr scrypt en cada envío del celular.
 * La clave es un HMAC con una llave al azar del proceso: el PIN no queda en memoria en claro.
 */
export function crearCachePin(ttlMs = 10 * 60 * 1000) {
  const llave = crypto.randomBytes(32);
  const mapa = new Map();
  const clave = (base, pin, hash) => crypto.createHmac('sha256', llave).update(`${base}\0${pin}\0${hash}`).digest('base64');
  return {
    tiene(base, pin, hash) {
      const k = clave(base, pin, hash), t = mapa.get(k);
      if (t && t > Date.now()) return true;
      if (t) mapa.delete(k);
      return false;
    },
    poner(base, pin, hash) {
      if (mapa.size > 5000) mapa.clear();
      mapa.set(clave(base, pin, hash), Date.now() + ttlMs);
    },
    vaciar() { mapa.clear(); }
  };
}
