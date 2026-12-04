// Límite de intentos fallidos de PIN por IP (ventana deslizante en memoria).
// Un solo proceso alcanza para este servicio; si algún día se escala a varias réplicas, pasar esto a Postgres.
export function crearLimiteFallos({ max, ventanaMs }) {
  const mapa = new Map(); // ip → [timestamps]
  const vivos = ip => {
    const ahora = Date.now();
    const l = (mapa.get(ip) || []).filter(t => ahora - t < ventanaMs);
    if (l.length) mapa.set(ip, l); else mapa.delete(ip);
    return l;
  };
  return {
    bloqueado: ip => vivos(ip).length >= max,
    fallo(ip) {
      if (mapa.size > 20000) mapa.clear();
      const l = vivos(ip); l.push(Date.now()); mapa.set(ip, l);
    },
    limpiar: ip => mapa.delete(ip),
    vaciar: () => mapa.clear()
  };
}
