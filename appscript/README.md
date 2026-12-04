# Control de cajones C/D — versión Google Apps Script

Misma app que `../web`, pero corriendo sobre una planilla de Google: la planilla es la base de datos
y Apps Script sirve la página y la API. No necesita servidor.

## Archivos

- `Código.js` — backend (doGet/doPost, validaciones, cálculo de cobertura).
- `index.html` — la página del celular (agentes y Coordinación).
- `appsscript.json` — manifiesto (zona horaria, publicación como app web).

## Instalar

1. Crear una planilla de Google nueva → **Extensiones → Apps Script**.
2. Pegar `Código.js` en el archivo de código y crear un archivo HTML llamado `index` con el contenido
   de `index.html`. En **Configuración del proyecto** activar "Mostrar el archivo de manifiesto
   appsscript.json" y reemplazarlo por el de esta carpeta.
   (Alternativa: [clasp](https://github.com/google/clasp) con `clasp create --type sheets` y `clasp push`.)
3. Ejecutar una vez la función `configurar()`: crea las hojas (Cajones, Bases, Visitas, Servicios,
   Cobertura, Cobertura cajones). Después, en **Activadores**, agregar uno para `actualizarCobertura`
   por tiempo, cada 15 minutos.
4. Cargar datos:
   - **Bases**: `base`, `pin`. La fila `COORDINACION` es el PIN de la vista de Coordinación.
   - **Cajones**: `id, base, circuito, direccion, lat, lng, horario, activo` (`activo = NO` lo oculta).
   Hay ejemplos de formato en `../web/seed/`.
5. **Implementar → Nueva implementación → Aplicación web**, ejecutar como "Yo" y acceso "Cualquier
   persona". La URL `/exec` es el link para los agentes.

## A tener en cuenta

- El estado de los services se cambia a mano en la hoja Servicios (columna `estado`).
- Celulares con varias cuentas de Google iniciadas pueden mostrar "No se pudo abrir el archivo";
  se resuelve en modo incógnito o con la variante de URL `https://script.google.com/a/~/macros/s/<ID>/exec`.
- Límites propios de Apps Script (cuotas diarias, ejecuciones simultáneas). Para el volumen de un
  operativo de ~15 bases anduvo bien en la prueba piloto.
