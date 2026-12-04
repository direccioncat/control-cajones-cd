# Control de cajones de carga y descarga

App para celular con la que los agentes de tránsito relevan los cajones de carga y descarga asignados
a su base: estado del cajón (Libre / Cargando bien / Infracción con cantidad de actas), pedido de
service (demarcación, cartel, obstrucción, ubicación) y una vista de Coordinación con la cobertura
del día por base y por zona.

Ingreso: el agente elige su base, pone el PIN de la base y su CUIT (validado). Cada registro guarda la
ubicación del celular y marca si estaba lejos del cajón (> 80 m).

## Dos versiones, misma funcionalidad

| | `appscript/` | `web/` |
|---|---|---|
| Plataforma | Google Apps Script + planilla de Google | Node 22 + Express + PostgreSQL 16 (Docker) |
| Servidor | No necesita | Un servidor con Docker y HTTPS |
| Datos | En la planilla (se ven y editan directo) | En PostgreSQL; exporta CSV para Excel |
| Acceso | URL de `script.google.com` | Dominio propio |
| PIN | En texto en la hoja Bases | Hasheados (scrypt) |
| Límite de intentos | No | Sí (por IP, configurable) |
| Cobertura | Se recalcula cada 15 min | En el momento (caché de 60 s) |
| Pruebas automáticas | No | 44 pruebas (`npm test`) |

Cada carpeta tiene su README con la instalación.

## Datos

El repositorio no trae datos reales: solo ejemplos ficticios en `web/seed/`. Los cajones y los PIN de
las bases se cargan aparte (CSV o directamente en la planilla) y no deben subirse al repositorio.
