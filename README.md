# PROMADIS · Administración Integral — versión standalone

Versión independiente (fuera del Space) de la app de administración de
condominios de Jan, lista para correr en su propio servidor
(DigitalOcean Droplet) junto a JM Crew Central.

**Estado: construida y verificada localmente. NO desplegada todavía —
Jan la revisa antes de subirla al Droplet.**

## Qué incluye

- **Condominios**: alta/edición/baja, con datos bancarios de la asociación
  (banco, beneficiario, CLABE, cuenta) para pagos SPEI/CoDi y cuota mensual
  por defecto.
- **Unidades**: casa/departamento, cuota propia opcional, número de medidor.
- **Residentes**: propietario/inquilino, con **código personal de acceso de
  8 caracteres** (se genera solo o se captura; se puede regenerar).
- **Cargos/cuotas**: tipos cuota, agua y extraordinario; **generación
  mensual masiva** por condominio (un cargo por unidad, sin duplicar el
  mismo periodo/concepto); marcar pagado con fecha y método; cargo
  individual.
- **Lecturas de agua**: lectura en m³ con **foto del medidor** e historial
  con **consumo calculado** (diferencia contra la lectura anterior).
- **Reservaciones** de áreas comunes con aprobación (pendiente/aprobada/
  rechazada).
- **Anuncios** por condominio o generales.
- **Visitas** con código de acceso generado por visita.
- **Tickets/reportes** con estados abierto/en proceso/cerrado.
- **Notas de prueba (feedback)**.
- **Login de administrador** con contraseña (hash scrypt) y sesión de
  7 días.
- **Portal del residente**: con su código ve solo su unidad — saldo,
  cargos, lecturas y consumo, anuncios, reservaciones, visitas y
  reportes — y puede subir su lectura con foto, pedir reservación,
  registrar visita y abrir un ticket.
- **QR de pago**: endpoint `/api/payment-qr/:condoId` que devuelve los
  datos bancarios de la asociación y un QR (PNG) con beneficiario, banco,
  CLABE y, si se pide, monto y concepto.
- **Respaldo e importación JSON** (`/api/backup`, `/api/import`) para la
  migración de datos.

## Cómo correrla

Requisitos: Node.js 22 o más nuevo (usa `node:sqlite`, sin compilar nada).

```bash
cd promadis-server
npm install
PORT=3100 DATA_DIR=./data node server.js
```

- `PORT`: puerto HTTP (default **3100**; JM Crew Central usa el 3000).
- `DATA_DIR`: carpeta de datos (default `./data`). La base SQLite vive en
  `DATA_DIR/promadis.db`; las fotos se guardan dentro de la base como
  data URL, así que respaldar la carpeta `data/` respalda todo.

Al abrirla por primera vez pide **crear la contraseña de administrador**
(no trae ninguna de fábrica).

## Despliegue previsto en el Droplet (cuando Jan lo apruebe)

Mismo patrón que JM Crew Central: carpeta propia (p. ej.
`/opt/promadis`), servicio systemd propio con `PORT=3100` y
`DATA_DIR=/opt/promadis/data`, y Caddy con un subdominio propio
(p. ej. `promadis.…`) apuntando a `localhost:3100`. Nada de esto se ha
hecho todavía.

## Qué falta para migrar los datos reales

La app nueva arranca **vacía**. Los datos reales (5 condominios, 150+
residentes; hoy solo uno con datos cargados: Colinas de Juriquilla)
viven en el Space `app-administracion-condominios`. Para migrarlos falta:

1. **Exportar desde el Space** el respaldo completo usando la contraseña
   de administrador que **solo Jan tiene**. No se intentó entrar al Space
   ni se pidió la contraseña para esta preparación.
2. **Convertir ese respaldo al formato de importación de esta app**
   (el JSON de `/api/import`: tablas `condos`, `units`, `residents`,
   `charges`, `readings`, `reservations`, `announcements`, `visits`,
   `tickets`, `feedback`, `assets`). Si el respaldo del Space no coincide
   campo a campo, se escribe un convertidor puntual en el momento de la
   migración.
3. **Importar** desde el panel admin → Respaldo, y verificar conteos
   (condominios, unidades, residentes, cargos, lecturas) contra el Space.
4. **Verificar accesos**: login de admin con la contraseña que defina Jan
   y el portal de un residente con su código real.
5. **Definir la liga pública** (subdominio + HTTPS con Caddy) igual que se
   hizo con JM Crew Central.

## Notas técnicas

- Dependencias: solo `express` y `qrcode` (para el QR de pago).
- Las sesiones viven en la tabla `sessions` (token aleatorio, expiración
  de 7 días); el frontend guarda el token en `localStorage`.
- `/api/backup` no incluye sesiones ni la contraseña de administrador.
- `/api/import` omite registros cuyo `id` ya exista (no duplica) y corre
  en una sola transacción.
