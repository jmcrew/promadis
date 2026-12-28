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
- **Unidades**: casa/departamento, cuota propia opcional, número de medidor
  y **referencia de pago** única por unidad (numérica, 6-7 dígitos, se
  genera sola y el admin la puede cambiar desde la tabla de Unidades).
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
  CLABE y, si se pide, monto, concepto y la **referencia de pago** de la
  unidad (para el residente entra sola en el payload).
- **Conciliación bancaria** (sección «Conciliación» del panel admin):
  el admin sube el estado de cuenta en **CSV o Excel (.xlsx)** — o pega
  el texto — y la app guarda los movimientos sin duplicar los ya
  importados (huella por fecha + monto + concepto + saldo). Cada depósito
  se identifica solo: **(a)** si el concepto trae la referencia de pago de
  una unidad, la coincidencia es con esa unidad; **(b)** si no, propone
  las unidades con cargos pendientes de ese monto exacto. El admin
  confirma o reasigna a mano; al confirmar, los cargos pendientes de la
  unidad se marcan **pagados** (fecha = la del depósito, método
  «transferencia») del más antiguo al más nuevo hasta cubrir el monto, y
  la asignación se puede **deshacer** (los cargos regresan a pendientes).
  También se pueden ignorar/reactivar o eliminar movimientos. El
  residente ve su referencia **en grande** en «Datos de pago» de su
  portal, con la instrucción de usarla al transferir.
- **Agentes y bitácora de visitas a plaza**: el personal de la
  administradora. El admin crea agentes (nombre, puesto, teléfono, correo)
  con **código personal de 8 caracteres** — igual que los residentes — y
  les **asigna las cuentas** (condominios) que atienden. Cada agente tiene
  su **portal propio** donde solo ve sus cuentas asignadas y registra sus
  **visitas a la plaza**: fecha y hora, motivo/actividad (rondín,
  supervisión, mantenimiento, cobranza, junta, otro), descripción de lo
  realizado y **fotos de evidencia** (varias; se guardan como assets y solo
  las pueden ver el admin y el agente dueño). El admin también puede
  registrar visitas por un agente y consultar la bitácora completa con
  filtros por cuenta y por agente, en la sección «Agentes». Ojo: esta
  bitácora **no** es la pestaña «Visitas», que es la de invitados a las
  unidades con código de acceso a caseta.
- **Reportes mensuales imprimibles** (sección «Reportes mensuales» del
  panel admin; se abren en pestaña nueva listos para imprimir o guardar
  como PDF):
  - **De actividades**, por condominio y mes: las visitas del agente del
    mes (fecha, agente, motivo, descripción y fotos) más el resumen del
    mes (tickets abiertos/cerrados, anuncios y reservaciones). El agente
    también puede generarlo desde su portal, solo para sus cuentas.
  - **Financiero**, por condominio y mes: cargos generados (por tipo),
    cobranza del mes (pagados con fecha y método), depósitos conciliados
    del mes (tabla de conciliación bancaria) y pendientes al cierre, con
    totales.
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
   `agents`, `agent_condos`, `charges`, `readings`, `reservations`,
   `announcements`, `visits`, `agent_visits`, `tickets`, `feedback`,
   `assets`, `bank_movements`). Si el respaldo del Space no coincide
   campo a campo, se escribe un convertidor puntual en el momento de la
   migración.
3. **Importar** desde el panel admin → Respaldo, y verificar conteos
   (condominios, unidades, residentes, cargos, lecturas) contra el Space.
4. **Verificar accesos**: login de admin con la contraseña que defina Jan
   y el portal de un residente con su código real.
5. **Definir la liga pública** (subdominio + HTTPS con Caddy) igual que se
   hizo con JM Crew Central.

## Notas técnicas

- Dependencias: `express`, `qrcode` (QR de pago) y `xlsx` (leer los
  estados de cuenta en Excel de la conciliación).
- La tabla `bank_movements` guarda los movimientos importados (incluida
  en `/api/backup`); la columna `units.pay_ref` se agrega sola al
  arrancar si la base es de una versión anterior, y a las unidades sin
  referencia se les genera una automáticamente.
- Las tablas `agents`, `agent_condos` y `agent_visits` (bitácora) y la
  columna `sessions.agent_id` también se crean solas al arrancar si la
  base es de una versión anterior, sin perder datos; las tres tablas van
  incluidas en `/api/backup`.
- Las sesiones viven en la tabla `sessions` (token aleatorio, expiración
  de 7 días); el frontend guarda el token en `localStorage`.
- `/api/backup` no incluye sesiones ni la contraseña de administrador.
- `/api/import` omite registros cuyo `id` ya exista (no duplica) y corre
  en una sola transacción.
