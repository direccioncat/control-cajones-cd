-- Esquema de Control de cajones C/D. Es idempotente: se puede correr todas las veces que haga falta
-- (lo corre el servicio al arrancar y también `npm run seed`).

-- Bases de despliegue + la fila especial de Coordinación (es_coordinacion = true, no tiene cajones).
CREATE TABLE IF NOT EXISTS bases (
  nombre           text PRIMARY KEY,
  pin_hash         text NOT NULL,          -- scrypt$N$r$p$sal$hash (nunca el PIN en texto plano)
  es_coordinacion  boolean NOT NULL DEFAULT false,
  creado           timestamptz NOT NULL DEFAULT now(),
  actualizado      timestamptz NOT NULL DEFAULT now()
);

-- Equivale a la hoja Cajones. "activo = false" es lo que en la hoja era activo = NO.
CREATE TABLE IF NOT EXISTS cajones (
  id          text PRIMARY KEY,
  base        text NOT NULL,
  circuito    text NOT NULL DEFAULT '',
  direccion   text NOT NULL DEFAULT '',
  barrio      text,
  comuna      text,
  lat         double precision,
  lng         double precision,
  horario     text NOT NULL DEFAULT '',
  activo      boolean NOT NULL DEFAULT true,
  actualizado timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cajones_base_idx ON cajones (base) WHERE activo;

-- Equivale a la hoja Visitas (mismas columnas y mismo orden).
CREATE TABLE IF NOT EXISTS visitas (
  id              bigserial PRIMARY KEY,
  ts_servidor     timestamptz NOT NULL DEFAULT now(),
  fecha           date NOT NULL,             -- día en America/Argentina/Buenos_Aires
  ts_celular      text NOT NULL DEFAULT '',
  uuid            text NOT NULL UNIQUE,      -- idempotencia: el celular reintenta con el mismo uuid
  base            text NOT NULL,
  cuit            char(11) NOT NULL,
  cajon_id        text NOT NULL,
  estado          text NOT NULL CHECK (estado IN ('libre', 'ocupado_bien', 'infraccion')),
  cantidad_actas  integer CHECK (cantidad_actas BETWEEN 1 AND 50),
  observacion     text NOT NULL DEFAULT '',
  lat             double precision,
  lng             double precision,
  precision_m     double precision,
  distancia_m     integer,
  lejos           text NOT NULL CHECK (lejos IN ('SI', 'no', 'sin GPS'))
);
CREATE INDEX IF NOT EXISTS visitas_fecha_base_idx ON visitas (fecha, base);
CREATE INDEX IF NOT EXISTS visitas_cajon_fecha_idx ON visitas (cajon_id, fecha);

-- Equivale a la hoja Servicios. "tipos" queda con el texto legible (como en la hoja);
-- "tipos_claves" guarda las claves para poder contar por tipo con SQL.
CREATE TABLE IF NOT EXISTS servicios (
  id            bigserial PRIMARY KEY,
  ts_servidor   timestamptz NOT NULL DEFAULT now(),
  fecha         date NOT NULL,
  ts_celular    text NOT NULL DEFAULT '',
  uuid          text NOT NULL UNIQUE,
  base          text NOT NULL,
  cuit          char(11) NOT NULL,
  cajon_id      text NOT NULL,
  direccion     text NOT NULL DEFAULT '',
  tipos         text NOT NULL,
  tipos_claves  text[] NOT NULL,
  comentario    text NOT NULL DEFAULT '',
  lat           double precision,
  lng           double precision,
  precision_m   double precision,
  distancia_m   integer,
  lejos         text NOT NULL CHECK (lejos IN ('SI', 'no', 'sin GPS')),
  estado        text NOT NULL DEFAULT 'Pendiente' CHECK (estado IN ('Pendiente', 'Resuelto')),
  resuelto_ts   timestamptz
);
CREATE INDEX IF NOT EXISTS servicios_pend_idx ON servicios (base, cajon_id) WHERE estado = 'Pendiente';

-- La cobertura no necesita tabla: se calcula con SQL al pedir el resumen (ver src/cobertura.js).
