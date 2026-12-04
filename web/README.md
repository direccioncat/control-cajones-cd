# Control de cajones C/D — servicio web

Página para celular con la que los agentes de tránsito controlan los cajones de carga y descarga
(Libre / Cargando bien / Infracción con actas, pedido de service) y vista de Coordinación con la
cobertura del día por base y por zona. Es el port de la versión en Google Apps Script
(carpeta `../appscript`) a un servicio propio: **Node 22 + Express + PostgreSQL**.

- `/` → la página (HTML/JS estático, sin build).
- `/api/...` → API JSON. `/salud` → healthcheck.

## Correr local

```bash
cp .env.ejemplo .env          # y ajustá DATABASE_URL a tu Postgres
npm install
npm run seed -- --bases seed/ejemplo_bases.csv --cajones seed/ejemplo_cajones.csv
npm run dev                   # http://localhost:3000
npm test                      # usa TEST_DATABASE_URL (por defecto postgres://postgres@127.0.0.1:55432/cajones_test; la borra y la recrea)
```

El esquema (`db/schema.sql`) es idempotente y lo aplica el servicio al arrancar y el seed.

## Cargar datos

Dos CSV con las mismas columnas que las hojas de la planilla (separador `,` o `;`):

- `bases.csv`: `base,pin`. La fila `COORDINACION` es el PIN de Coordinación.
- `cajones.csv`: `id,base,circuito,direccion,lat,lng,horario,activo` (+ `barrio`, `comuna` opcionales).
  `activo = NO` lo oculta. Acepta coma decimal en lat/lng.

```bash
npm run seed -- --bases bases.csv --cajones cajones.csv
```

Es un *upsert*: se puede volver a correr para cambiar un PIN o actualizar cajones. Los PIN se
guardan hasheados (scrypt) y nunca se imprimen. **No subas los CSV reales a ningún repo.**

## Exportar para la oficina (Excel / Sheets)

Solo con el PIN de Coordinación. Desde la vista de Coordinación hay botones de descarga, o:

```bash
curl -H "X-Pin: <PIN de Coordinación>" -o visitas.csv   https://<dominio>/api/export/visitas.csv
curl -H "X-Pin: <PIN de Coordinación>" -o servicios.csv https://<dominio>/api/export/servicios.csv
curl -H "X-Pin: <PIN de Coordinación>" -o cob.csv       https://<dominio>/api/export/cobertura_cajones.csv
```

Opcionales en la query: `desde=AAAA-MM-DD`, `hasta=AAAA-MM-DD`, `sep=,` (por defecto `;`, que es lo
que espera Excel en español). UTF-8 con BOM. También acepta `POST` con `{"pin": "..."}` en el cuerpo.

## Desplegar con Docker

`docker-compose.yml` levanta la app y su propia base PostgreSQL 16 (volumen `cajones-db`).

1. Crear `.env` al lado del compose con `CAJONES_DB_PASSWORD=<clave larga, solo letras y números>`
   (va dentro de una URL). Opcional: `CAJONES_PUERTO` (por defecto 3000).
2. Levantar: `docker compose up -d --build`.
3. Cargar los datos reales (con los CSV en `./datos`, que está en `.gitignore`):
   ```bash
   docker compose run --rm -v "$PWD/datos:/datos:ro" cajones \
     node scripts/seed.js --bases /datos/bases.csv --cajones /datos/cajones.csv
   ```
   Borrar los CSV del servidor después de cargarlos.
4. Poner delante un proxy inverso con HTTPS (Nginx, Caddy, Traefik, un balanceador, etc.).
   **HTTPS es obligatorio**: el navegador del celular no da la ubicación en HTTP.
   Con un proxy delante, `TRUST_PROXY=1` (por defecto) hace que el límite de intentos use la IP real.
5. Probar `https://<dominio>/salud` → `{"ok":true}` y entrar con una base.

Respaldo de la base: `docker compose exec cajones-db pg_dump -U cajones cajones > cajones_$(date +%F).sql`.

Sin Docker: Node 22 + un PostgreSQL 16 cualquiera, `DATABASE_URL` en el entorno y `npm start`.

**Ojo con el límite de intentos:** cuenta los PIN fallidos por IP (10 cada 15 min) y las llamadas a la API
por IP (300 por minuto). Si los celulares salen a internet detrás de un NAT común (una sola IP para todos),
hay que subir `PIN_FALLOS_MAX`, `API_POR_MINUTO` y `REGISTROS_POR_MINUTO` en el `.env` del compose.

## API (equivale 1:1 a `despachar_` de Apps Script)

| Acción | Ruta | Quién |
|---|---|---|
| bases | `GET /api/bases` | cualquiera |
| cajones (+ hoy y services pendientes) | `POST /api/cajones` | base |
| hoy | `POST /api/hoy` | base |
| registrar visita | `POST /api/registrar` | base |
| pedir service | `POST /api/service` | base |
| resumen | `POST /api/resumen` | Coordinación |
| recalcular (botón Actualizar) | `POST /api/recalcular` | Coordinación |
| marcar service Resuelto/Pendiente | `POST /api/service_estado` `{uuid, estado}` | Coordinación (nuevo) |

Todas reciben `{base, pin, ...}` en JSON y devuelven `{ok, ...}` o `{ok:false, error}` con código HTTP
(400 validación, 401 PIN, 403 no permitido, 429 límite). Mismas validaciones que antes: CUIT con dígito
verificador, estados, actas 1–50 con infracción, tipos de service, comentario obligatorio con "Otro" y
de hasta 200, cajón de la base, uuid único (reintentos idempotentes), distancia y marca de lejos (>80 m).

## Diferencias con la versión Apps Script

- **Datos en PostgreSQL** en vez de la planilla. Las tablas `visitas` y `servicios` tienen las mismas columnas que las hojas.
- **Cobertura**: ya no hay hoja Cobertura ni activador cada 15 min; se calcula con SQL al pedir el resumen,
  con caché de 60 s que se invalida al registrar algo o al tocar **Actualizar**. El aviso "Ya estaba al día /
  Otro coordinador está actualizando" ya no existe (siempre recalcula). La hoja "Cobertura cajones" pasa a ser
  la descarga `cobertura_cajones.csv`.
- **Estado de los services**: antes se cambiaba a mano en la hoja. Ahora con `POST /api/service_estado`
  o con SQL (`UPDATE servicios SET estado='Resuelto' WHERE uuid='...'`).
- **PIN hasheados** (scrypt) y límite de intentos fallidos por IP (10 cada 15 min, configurable).
  Los errores internos ya no se muestran al celular (antes devolvía el texto de la excepción).
- **Idempotencia** por uuid sobre toda la tabla (antes miraba solo las últimas 500 filas de Visitas).
- La página ya no tiene la franja de Apps Script ni corre en iframe; el JS pasó a `public/app.js` (CSP sin
  `unsafe-inline` para scripts). Se agregaron botones de descarga CSV en la vista de Coordinación.
- El orden de las bases en el selector es por número de base (antes, el orden de las filas de la hoja).
- Si el servidor responde 429/5xx, la cola del celular conserva el registro y reintenta (antes solo
  reintentaba si no había señal).
