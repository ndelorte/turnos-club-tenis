# Changelog

## Sin publicar

- **Liga por equipos (Liga de Verano / Invierno)** (migración `liga_equipos`). Nuevo tipo de torneo que se crea desde _Torneos_: cada equipo paga una **inscripción única** ($ 120.000) y **los dos equipos pagan cada partido** ($ 90.000 cada uno); ambos precios se editan en _Config > Tarifas_. Al cargar el partido desde la planilla se eligen local y visitante. Botón **«Importar equipos desde la web»**: trae los equipos de la edición en juego de la web del club con su categoría y su capitán (repetible, con vista previa). Botón **«Pasar partidos de otros torneos por equipos»**: mueve a la liga los partidos de hoy en adelante ya cargados en otros torneos por equipos, con el cobro de la liga.
- **Login más firme**: cada intento se anota antes de comparar la contraseña, así una ráfaga simultánea ya no saltea el límite de 5 por usuario+IP; se suma un tope de 30 por usuario desde cualquier IP. Un usuario inexistente tarda lo mismo que uno real. Alta, restablecimiento y cambio rechazan claves sin letras, iguales al usuario o armadas con palabras comunes; restablecer una clave también levanta el bloqueo. El login usa un candado propio y no demora reservas ni cobros.

## 1.4.0

Último release sobre SQLite en la PC del club; punto de retorno antes de pasar a la nube. Incluye 6 migraciones.

- **Tarifas simples** (migración `tarifas_simples`). `PriceRule` desaparece: los precios viven en _Config > Tarifas_ (sin luz / con luz, clase particular mañana / tarde, localía de equipos de 6 y de 4). Los valores de las reglas existentes se convierten solos (valle = sin luz, pico = con luz) y los ajustes ya cargados no se pisan. Turnos y fijos llevan `lights`; cambiar una tarifa actualiza los alquileres futuros.
- **Planes de entrenamiento** (`plan_entrenamiento`): grupos de 1, 2 y 3 días por semana, escuelita y menores, con precio editable en Config.
- **Profesor = cliente** (`profesor_cliente`): la deuda de las canchas de clase se ve en la ficha del cliente del profesor; distintivo «Profe» en la lista de clientes.
- **Torneos** (`inscripcion_categoria_fee`, `localia_por_partido`): inscripción por jugador con categoría; en los torneos por equipos el valor cargado es la **localía** y queda como deuda del capitán, por partido. Los torneos se arman desde la grilla; se quitó la pantalla de bloqueo masivo. Nuevo rol **COORD_TORNEOS** (arma y edita torneos; recepción sólo los ve). Los torneos se cobran también desde la planilla del día.
- **Caja general** (`caja_general`, `/caja/general`, sólo ADMIN): un renglón por día con el total automático por medio y cierre real editable (`CashClose`, auditado).
- **Ficha del cliente**: historial con compras de buffet, alquileres, inscripciones y localías, filtrable por tipo y por deuda.
- **Buffet**: la venta «a cuenta» pasa a llamarse «Fiar al cliente»; catálogo de artículos editable.
- **Grilla**: arrastrar un alquiler para cambiarlo de cancha u horario; los turnos cancelados se ocultan por defecto («Mostrar cancelados» los muestra).
- **Tests**: la suite de migraciones con datos cubre ahora `tarifas_simples` (conversión, defaults, conservación de turnos y series) y las cinco aditivas; e2e actualizados a los flujos nuevos (22 verdes).
- **Pendiente conocido**: `blockCourts` / `releaseBlocks` (`src/server/tournaments.ts`) ya no tienen pantalla (se eliminaron después de esta versión).

## 1.3.2

- Torneo por equipos desde la grilla: campo «Canchas» (3 por defecto) que reserva el encuentro en esa cantidad de canchas consecutivas desde la elegida, todo o nada (si alguna está ocupada no se reserva ninguna y se indica cuál).

## 1.3.1

- Menú de recepción: sólo Hoy, Semana, Buffet, Clientes, Fijos y Torneos, en ese orden (el administrador sigue viendo todas las secciones).

## 1.3.0

Quick wins de la auditoría UX/UI. Sin cambios de lógica de negocio.

- **Grilla con columnas fijas (H1).** Las canchas se reparten el ancho (`minmax(0,1fr)`, mínimo 84 + n × 140 px): ya no crecen con el texto largo. Entran las 4 canchas en 1366 y en 820 px. Los bloques cortan el texto (`truncate`, `min-w-0`) y muestran el texto completo en el tooltip.
- **Navegación móvil por rol (H2).** Debajo de `sm`, barra inferior fija «Hoy · Buffet · Clientes · Más»; «Más» abre el resto de las secciones según el rol, la cuenta y «Salir». Entre `sm` y `lg` el nombre del usuario ya no tapa ítems. `aria-current`, landmark `nav` y foco conservados.
- **Buffet, la venta primero (H3).** El formulario va antes que la consulta de deuda; el buscador de clientes no lista nada sin texto; en celular «Total + Registrar venta» queda en una barra pegajosa sobre la navegación.
- **«Nuevo turno» visible (H4).** Botón primario sobre la grilla: abre el diálogo con la primera cancha libre desde la próxima media hora. Las celdas libres muestran un «+» tenue.
- **Rótulos de partidos (H5).** «Torneo mensual», «Interparque» o «Torneo por equipos» según `Tournament.format` en grilla, semana y detalle (`BookingView.tournamentFormat`, `bookingTypeLabel`).
- **Precio y saldo (H6).** «Debe $ X», «$ pagado de $ total», «$ total ✓ EF/MP»; sin monto en bloques de precio 0.
- **Contraste (H10).** La línea secundaria usa el mismo color que la principal, sin `opacity-80`. Test de contraste WCAG AA para todos los colores de tipo y de torneo (`contrastRatio`).
- **404 y errores en español (H12).** `not-found.tsx` y `(app)/error.tsx` con «Reintentar» y «Volver a Hoy».
- **Objetivos táctiles (H9).** `pointer-coarse:` en botones (sm 40 px, normal 44 px), chips del buffet, «Quitar» de torneos y links de la barra superior en 44 px.
- **Textos de caja y buffet (H13).** Concepto «Turno del día · 13/10 · Lucía Fernández» (rótulo del tipo + día/mes, no el enum ni la fecha ISO). El párrafo de «Cobrar mes»/pro-shop del buffet se reemplazó por «Enter registra la venta.».
- **Confirmar el cobro de fiado (H14).** Paso de confirmación inline «¿Cobrar $ 4.500 en Efectivo?» con Confirmar / Cancelar.
- **Nombre del club (H15).** `club_name` por defecto: el nombre del club (defaults y seed). Las bases existentes conservan su valor; se edita en Config › Datos del club.

## 1.2.0

Partidos de torneo cargados desde la grilla, como un alquiler.

- «Nuevo turno» suma los tipos _Torneo mensual_, _Interparque_ y _Torneo por equipos_: nombre del torneo (con sugerencias), categoría, jugadores, cancha, inicio y duración (grilla de 30', mínimo 1 h). Sin cliente ni precio. Lo puede usar RECEPCION.
- `createTournamentMatch`: busca el torneo por nombre normalizado (espacios, mayúsculas y tildes) dentro del mismo formato o lo crea (mensual verde `#38761D`, interparque rojo `#E06666`, equipos con el color del tipo); amplía sus fechas; un torneo cancelado no admite partidos. Mismas validaciones que un turno (horario, grilla, duración, pasado, cancha activa, conflictos).
- Migración `tournament_matches`: `Tournament.format` (los torneos por equipos existentes pasan a `EQUIPOS`) y `Booking.players`.
- Grilla y semana muestran «torneo · categoría · jugadores» con el color del torneo; el detalle del turno muestra y edita categoría y jugadores; los partidos aparecen en los bloqueos del torneo.

## 1.1.0

Seguimiento de quién debe qué.

- Inscripciones de torneo vinculadas a clientes (1 a N: single, pareja, equipo) con buscador y alta rápida; el nombre sale de los clientes si no se escribe; los vínculos se editan después. La cuota de inscripción pasa a ser deuda de cada cliente vinculado.
- Buffet «a cuenta de…» (fiado): venta sin medio de pago, cargada a un cliente, que no entra en caja hasta cobrarla. `settleBuffetSales` (también RECEPCION) la cobra con un medio habilitado. Migración `buffet_fiado` (`BuffetSale.clientId/paid/paidAt/paidMethod/paidById`, `method` opcional); las ventas existentes quedan cobradas con `paidAt = createdAt` y `paidMethod = method`.
- Caja, totales del buffet y reporte de recaudación cuentan el buffet por fecha y medio de **cobro**, nunca las ventas pendientes.
- `debtSummary` (deuda/saldo de muchos clientes en lote, un único cálculo compartido con `clientBalance`); `/clientes` con columna Deuda y filtro «Solo deudores» (orden por deuda).
- Buffet: «Buscar cliente» con deuda total, detalle (inscripciones, buffet a cuenta, turnos, cuotas), «Cobrar buffet pendiente», «Cobrar inscripción» y link a la ficha; usable en celular.
- Plantilla de WhatsApp `wa_deuda` (editable en Config) y botón «Recordar deuda» en la ficha y en el buffet.
- Ficha del cliente: desglose de la deuda por categoría (Turnos, Clases/Cuotas, Torneos, Buffet) y lista de ventas a cuenta pendientes con «Cobrar».

## 1.0.5

- Fix: la baja de un alumno también lo quita de las clases canceladas por edición en las que tenía pagos anulados (los pagos anulados quedan en el turno).

## 1.0.4

- Fix: dar de baja a un alumno "desde esta clase" también lo quita de las clases canceladas por una edición de la serie (antes reaparecía al revivirlas y se le volvía a cobrar la cuota).
- Fix: sólo las clases confirmadas (dictadas) generan la cuota mensual; una clase liberada no.
- Fix: no se puede revertir la liberación de una fecha en una cancha desactivada.

## 1.0.3

- Fix: editar un turno o una serie valida cliente/profesor (referencias inexistentes dan "no existe", no "cancha ocupada"; no se puede quitar el cliente de un turno ni el profesor de una clase).
- Fix: el cuadro de cuotas mensuales usa el mismo criterio que el cobro y la deuda, y lista a los ex alumnos con meses pendientes.
- Fix: en un entrenamiento mensual, inscribir a un alumno sin cupo en ninguna fecha se rechaza (antes quedaba en el roster y se le cobraba la cuota).
- Fix: las series ya generadas hasta su fin de vigencia no se reprocesan en cada carga de la grilla.
- e2e: cambio de cuota mensual desde el mes siguiente conserva el mes ya cobrado.

## 1.0.2

- Fix: los fijos de una cancha desactivada ya no generan turnos ocultos (que sumaban deuda al cliente); al reactivarla se retoma desde hoy, sin fechas pasadas.

## 1.0.1

- Fix: el reporte de ocupación ya no supera el 100 % cuando una cancha desactivada tuvo turnos en el rango.

- Cuota mensual con historial (`SeriesPriceChange`): cambiar la cuota no altera meses anteriores.
- Cuota mensual siempre pagable: deuda y cobro usan el mismo criterio de elegibilidad; no se inscribe en UNA clase de una serie mensual.
- Límite de intentos de login (5 fallos / 10 min -> bloqueo de 5 min, por usuario+IP, en memoria).
- Importador: el profesor de las clases grupales es obligatorio (`profesor`, `--coach-grupal` o `--permitir-a-definir`).
- `npm run db:migrate:safe`: backup + migrate deploy + chequeo de integridad; test de migraciones con datos.
- Tests: tabla de operaciones exclusivas de ADMIN, e2e de edición de fijo desde una fecha y de bloqueo masivo de torneo con conflicto.

## 1.0.0

Primera versión estable.

### Turnos y grilla

- Grilla del día (columnas = canchas, filas de 30', "8:00 a 8:30"), usable en tablet/celular; vista semanal.
- Alta, edición, cancelación y reprogramación con validación de grilla de 30', duración mínima de 1 h y horario de apertura configurable, **en el servidor**.
- Imposible solapar turnos: chequeo transaccional serializado + trigger SQLite (test de concurrencia).
- Colores por tipo como en la planilla del club; cancelados/"no vino" en gris sin bloquear el horario.

### Series y clases

- Fijos semanales y clases recurrentes: materialización a 26 semanas, extensión idempotente, liberar/revertir fecha, editar desde una fecha, baja, reporte de conflictos.
- Clases particulares (bloque del profesor) y grupales con cupo y roster de alumnos; cuota mensual de entrenamiento por alumno.

### Torneos

- Datos, inscriptos con cobro de inscripción, color y bloqueo masivo (canchas × fechas × franja × días) con vista previa de conflictos y etiqueta por bloque.

### Cobros, buffet y caja

- Tarifas por tipo / día / franja / socio, precio sugerido con prorrateo y snapshot; estado de pago derivado; pagos y ventas se anulan (nunca se borran) con `AuditLog`.
- Buffet con carga rápida (artículos frecuentes), caja del día (buffet, canchas, efectivo, MP, total) y por rango, separando Canchas y Buffet por medio de pago.
- Medios de pago configurables (Efectivo y Mercado Pago por defecto).

### Administración

- Roles ADMIN / RECEPCION verificados en el servidor; reportes de ocupación y recaudación con export CSV; configuración de canchas, horarios, tarifas, usuarios, plantillas de WhatsApp y datos del club.
- WhatsApp: links `wa.me` con plantillas (confirmación / recordatorio).
- Clientes con historial, deuda y saldo a favor.

### Operación

- `npm run backup` (copia consistente fechada), restauración documentada, `npm run import:planilla` para migrar desde Google Sheets.
- Tests: unitarios del dominio (cobertura ≥ 95 %), integración de servicios y e2e de los flujos críticos con Playwright.
