// Configuración por variables de entorno (ver .env.ejemplo).
const num = (v, def) => (v === undefined || v === '' ? def : Number(v));

export const config = {
  databaseUrl: process.env.DATABASE_URL || 'postgres://cajones:cajones@localhost:5432/cajones',
  port: num(process.env.PORT, 3000),
  zonaHoraria: process.env.ZONA_HORARIA || 'America/Argentina/Buenos_Aires',
  distLejosM: num(process.env.DIST_LEJOS_M, 80),
  // Proxies delante del servicio (Caddy = 1). Hace que req.ip sea la IP real del celular.
  trustProxy: num(process.env.TRUST_PROXY, 1),
  // Segundos que dura el caché en memoria del resumen de Coordinación.
  cacheResumenS: num(process.env.CACHE_RESUMEN_S, 60),
  // PIN incorrecto: máximo de intentos fallidos por IP en la ventana (minutos).
  pinFallosMax: num(process.env.PIN_FALLOS_MAX, 10),
  pinFallosVentanaMin: num(process.env.PIN_FALLOS_VENTANA_MIN, 15),
  // Pedidos a la API por IP y por minuto (varios agentes pueden compartir IP de la operadora: generoso).
  apiPorMinuto: num(process.env.API_POR_MINUTO, 300),
  // Registros (visitas + services) por IP y por minuto.
  registrosPorMinuto: num(process.env.REGISTROS_POR_MINUTO, 120),
  logPedidos: process.env.LOG_PEDIDOS === '1'
};
