# Organizador de Turnos — Plan y reglas de negocio

Sistema interno (solo staff) para gestionar los turnos de 4 canchas de tenis, clases, torneos, cobros y un anotador de buffet.

> **Estado: v1.4.0.** Este documento es la fuente de verdad de los requisitos y las reglas de negocio (§1, §5, §6). El modelo de datos vigente está en `prisma/schema.prisma` (§4). Las fases y criterios de la v1.0 (§7 y §8) se conservan como historia.

---

## 1. Requisitos confirmados

| Tema           | Decisión                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Usuarios       | Solo staff. Roles: **ADMIN** (todo), **RECEPCION** (operación diaria: turnos, cobros y anulación de pagos; sin tarifas, config, caja ni reportes; ve torneos pero no los edita) y **COORD_TORNEOS** (arma/edita torneos; ve Hoy, Semana, Torneos, Clientes y Precios, sin buffet, fijos ni caja)                                                                              |
| Plataforma     | Web app (Next.js) en Vercel con base PostgreSQL (Neon), accesible desde cualquier navegador (celular, tablet, PC); sin depender de una PC del club |
| Canchas        | 4 (configurables: nombre, activa/inactiva)                                                                                                                                            |
| Horarios       | Lun–Vie 08:00–23:00, Sáb–Dom 08:00–20:00 (configurables por día de semana)                                                                                                            |
| Duración       | Mínimo 1 h, luego incrementos de 30 min (1:00, 1:30, 2:00, 2:30…). Inicio en grilla de 30 min (8:00, 8:30…)                                                                           |
| Tipos          | `FIJO`, `DIA` (del día), `CLASE_PARTICULAR`, `CLASE_GRUPAL`, `TORNEO_EQUIPOS`, `TORNEO_SINGLE_DOBLE`, `INTERPARQUE` (§5.6b), `ANULADA` (cancha fuera de servicio, §5.8)                                                                                  |
| Fijos          | Semanal recurrente (mismo día/hora/cancha), con fecha de inicio y fin opcional. Se puede **liberar una fecha puntual** sin cancelar la serie                                          |
| Clases         | Profesor + alumno (particular) o profesor + lista de alumnos con cupo (grupal). Pueden ser puntuales o recurrentes semanales                                                          |
| Torneos        | Dos formatos de partido cargados **desde la grilla** como una reserva más: mensual y por equipos (varias canchas a la vez, con capitán y localía). Inscripción por jugador con categoría en los torneos individuales. Sin cuadros ni resultados. Sin bloqueo masivo (§5.7) |
| Clientes       | Agenda: nombre, teléfono, socio/no socio (sólo una marca: no cambia el precio), notas, distintivo «Profe». Historial filtrable (turnos, clases, torneos, buffet), deuda. Autocompletar al reservar |
| Pagos          | Tarifas simples (§5.4): sin luz / con luz, clase particular mañana / tarde y localía de equipos; planes de entrenamiento con cuota mensual (§5.8). Estado: `PENDIENTE` / `SENA` / `PAGADO` derivado de los pagos registrados. Sin pasarela online |
| Medios de pago | Efectivo, Transferencia, Mercado Pago (registro manual)                                                                                                                               |
| WhatsApp       | Botón que abre `wa.me` con mensaje pre-armado (confirmación / recordatorio). Plantillas editables                                                                                     |
| Reportes       | Ocupación (cancha / franja / tipo) y recaudación (día / mes), exportables a CSV. Solo ADMIN                                                                                           |
| Buffet         | Anotador: artículo, cantidad, precio unitario, medio de pago; varios artículos en la misma venta. Recepción carga; ADMIN ve totales de caja **separando buffet vs canchas**                                               |
| Caja general   | Un renglón por día con el total cobrado por medio y cierre real editable por el ADMIN (§5.5) |
| Idioma / zona  | UI en español (es-AR), moneda ARS en enteros (sin centavos), zona `America/Argentina/Buenos_Aires`                                                                                    |

Fuera de alcance v1: reservas online de clientes, pasarela de pagos, cuadros/fixture de torneos, bloqueo masivo de canchas por rango de fechas (para lluvia o mantenimiento está la reserva «Anulada», §5.8), notificaciones automáticas.

---

## 2. Stack

- **Next.js 15 (App Router) + TypeScript estricto** — Server Components + Server Actions; sin API REST pública salvo export CSV (route handlers).
- **Prisma + PostgreSQL** (Neon, una rama por uso: `production`, `dev`, `test`). La regla anti-solapamiento de turnos es una restricción `EXCLUDE` en la migración inicial.
- **Tailwind CSS + shadcn/ui** (Radix) para componentes; `lucide-react` para íconos.
- **Zod** para validar todo input de Server Actions.
- **iron-session + bcryptjs** para login con usuario/contraseña y cookie de sesión cifrada.
- **date-fns + @date-fns/tz** para fechas.
- **Vitest** (unit + integración contra Postgres, un schema por archivo, con pruebas de concurrencia entre procesos) y **Playwright** (e2e smoke).
- ESLint + Prettier. Scripts npm: `dev`, `build`, `start`, `lint`, `typecheck`, `test`, `test:e2e`, `db:migrate`, `db:seed`, `db:reset`.

---

## 3. Arquitectura

```
organizador-turnos/
├── prisma/
│   ├── schema.prisma
│   ├── migrations/
│   └── seed.ts                 # canchas, horarios, tarifas ejemplo, usuarios admin/recepcion, plantillas WA
├── src/
│   ├── domain/                 # LÓGICA PURA, sin Prisma ni Next. 100% testeada
│   │   ├── time.ts             # minutos<->"HH:mm", grilla de 30', validación de duración
│   │   ├── schedule.ts         # horarios de apertura, ¿rango dentro del horario?
│   │   ├── overlap.ts          # detección de solapamientos
│   │   ├── recurrence.ts       # expandir serie semanal a fechas (con vigencia)
│   │   ├── pricing.ts          # calcular precio según tarifas simples (sin/con luz, particular; prorrateo por bloques de 30')
│   │   ├── payments.ts         # estado de pago derivado, deuda
│   │   ├── whatsapp.ts         # normalizar teléfono AR + armar link wa.me con plantilla
│   │   └── types.ts            # enums y tipos compartidos
│   ├── server/                 # servicios con Prisma (usan domain/)
│   │   ├── db.ts
│   │   ├── auth.ts             # sesión, requireUser(), requireRole('ADMIN')
│   │   ├── bookings.ts         # crear/editar/cancelar con chequeo de conflictos en transacción
│   │   ├── recurring.ts        # series (fijos y clases recurrentes), materialización, liberar fecha
│   │   ├── tournaments.ts
│   │   ├── clients.ts, coaches.ts
│   │   ├── payments.ts
│   │   ├── buffet.ts
│   │   ├── reports.ts
│   │   └── settings.ts
│   ├── app/                    # rutas (ver §6). Server Actions en `actions.ts` por ruta
│   ├── components/             # UI (grilla, diálogos, tablas, shadcn en components/ui)
│   └── lib/                    # utils de formato (moneda, fechas), constants
├── tests/
│   ├── unit/                   # domain/*
│   ├── integration/            # server/* contra Postgres (schema temporal)
│   └── e2e/                    # Playwright
└── docs/PLAN.md
```

**Regla de oro:** toda regla de negocio vive en `src/domain` (puro) o `src/server` (transaccional). Los componentes y las Server Actions solo validan input (Zod), verifican rol y llaman servicios.

---

## 4. Modelo de datos (Prisma)

Convenciones: fechas de turno como `date String` `"YYYY-MM-DD"` (fecha local del club) + `startMin`/`endMin` `Int` (minutos desde 00:00). Evita todos los problemas de zona horaria. Dinero en `Int` (ARS). Enums como `String` validados por Zod (se mantienen como texto para simplificar migraciones).

El schema vigente es **`prisma/schema.prisma`** y sus migraciones están en `prisma/migrations/`. En la v1.0 se copiaba acá; se quitó la copia para que no se desactualice. Cambios del modelo desde la v1.0 (ver `CHANGELOG.md`):

- `User.role`: `ADMIN` | `RECEPCION` | `COORD_TORNEOS`.
- Series y clases (`sheet_parity`, `series_roster`, `series_price_history`): cobro `MENSUAL` por alumno (`monthlyPrice`, `Payment.period`), alumnos inscriptos en la serie e historial de precio de la serie.
- Buffet fiado (`buffet_fiado`): `BuffetSale.clientId / paid / paidAt / paidMethod / paidById`; `method` opcional.
- Varios artículos por venta (`buffet_varios_items`): `BuffetSale.ticketId` agrupa los renglones de una misma venta.
- Torneos desde la grilla (`tournament_matches`): `Tournament.format` (`MENSUAL` | `INTERPARQUE` | `EQUIPOS`) y `Booking.players`.
- Tarifas simples (`tarifas_simples`): se elimina `PriceRule`; las tarifas viven en `Setting`. `Booking.lights` y `RecurringSeries.lights`.
- Torneos (`inscripcion_categoria_fee`, `localia_por_partido`): `TournamentEntry.category`, `.fee` y `.bookingId` (la localía de un partido).
- Profesor = cliente (`profesor_cliente`): `Client.isCoach` y `Coach.clientId`.
- Entrenamiento (`plan_entrenamiento`): `RecurringSeries.plan`.
- Caja general (`caja_general`): tabla `CashClose` (un cierre real por día).
- Liga por equipos (`liga_equipos`): `Tournament.liga`, `Booking.awayTeamId` (equipo visitante) y `TournamentTeam.externalId` (equipo importado de la web).

---

## 5. Reglas de negocio (núcleo — máxima prioridad de tests)

### 5.1 Tiempo y horario

- `startMin % 30 === 0`, `(endMin - startMin) >= 60`, `(endMin - startMin) % 30 === 0`.
- El rango debe estar dentro de `OpeningHours[weekday]` (`startMin >= openMin && endMin <= closeMin`) y el día no estar `closed`.
- Crear un turno en el pasado (fecha+hora < ahora en zona del club) pide confirmación explícita (cualquier rol). Mover, intercambiar y editar el precio de turnos pasados está permitido a todos los roles.

### 5.2 Conflictos

- Dos turnos activos (`status = CONFIRMADO`) en la misma cancha y fecha se solapan si `a.start < b.end && b.start < a.end`. Turnos contiguos (10:00–11:00 y 11:00–12:00) **no** se solapan.
- Todo alta/edición de Booking se hace dentro de `prisma.$transaction` que: (1) busca solapamientos, (2) si hay, aborta con error `CONFLICT` listando los turnos en conflicto, (3) si no, escribe. `writeTx` toma un candado consultivo de Postgres que pone en fila todas las escrituras (también entre instancias) y la restricción `EXCLUDE` es la garantía final, por lo que es seguro ante doble click / dos recepcionistas.
- Operaciones masivas (serie nueva, equipo de torneo en varias canchas) devuelven **reporte de conflictos** antes de confirmar: el usuario elige "crear salteando conflictos" o "cancelar". Nunca se pisa un turno existente en silencio.

### 5.3 Series recurrentes (fijos y clases semanales)

- Se materializan ocurrencias `Booking` (con `seriesId`) desde `validFrom` hasta `min(validUntil, hoy + 26 semanas)`. `@@unique([seriesId, date])` garantiza idempotencia.
- `extendHorizon()`: al cargar la grilla de una fecha más allá de `materializedUntil`, se extienden las series activas (idempotente). También corre en el seed y al iniciar sesión.
- **Liberar fecha puntual:** la ocurrencia pasa a `status = LIBERADO` (queda la cancha libre, la serie sigue). Se puede revertir si la cancha sigue libre.
- **Editar serie desde una fecha X:** cancela (status `CANCELADO`, motivo "edición de serie") las ocurrencias futuras ≥ X **sin pagos** y regenera con los nuevos datos, con reporte de conflictos. Ocurrencias con pagos se mantienen y se informan.
- **Dar de baja serie:** `validUntil = fecha`, cancela ocurrencias futuras sin pagos.

### 5.4 Precios

- Tarifas simples en `Setting` (_Config > Tarifas_, sólo ADMIN), por hora y de lunes a domingo: `precio_sin_luz` y `precio_con_luz` (turno del día y fijo; la luz se marca al cargar el turno), `precio_particular_manana` (clase particular que empieza antes de las 13:00) y `precio_particular_tarde` (desde las 13:00), y `precio_equipos_6` / `precio_equipos_4` (localía de un equipo, §5.7). La liga por equipos tiene `precio_liga_partido` y `precio_liga_inscripcion` (§5.7).
- Al crear un turno se sugiere el precio con `pricing.ts`, prorrateado por bloques de 30'. La clase grupal y los torneos no tienen tarifa por hora ($ 0, sin advertencia). La marca socio no modifica el precio.
- El precio queda guardado en el Booking. Cualquier rol puede modificarlo desde el detalle del turno («Editar» al lado del precio), también en turnos pasados (queda en AuditLog, `BOOKING_PRICE_EDIT`).
- **Hora en que se prendió la luz** (`DayLights`, botón «Se prendió la luz» en la planilla del día, cualquier rol): una hora por día (en punto o y media) para todas las canchas. En turno del día y fijo, los bloques de 30' que empiezan desde esa hora se cobran con luz y los anteriores sin luz (ej. luz 18:30: 18–19 paga media y media; 18:30–19:30 todo con luz; 17:30–18:30 todo sin luz). Un turno marcado «con luz» va todo con luz. Al cargar, cambiar o borrar la hora se recalculan los turnos confirmados de ese día cuyo precio seguía la tarifa (los editados a mano no cambian; los que ya tienen pagos sí se recalculan y la diferencia queda como deuda o saldo). Queda en AuditLog (`DAY_LIGHTS_SET`).
- **Reprecio al cambiar tarifas** (`saveTariffs`): se actualizan los turnos futuros (de hoy en adelante, `CONFIRMADO`) de tipo día, fijo y clase particular, y las series, **sólo si no tienen pagos y su precio coincidía con el sugerido por la tarifa anterior**; los editados a mano o con cobros no cambian. Queda en AuditLog (`TARIFFS_UPDATE`).
- Tarifa sin cargar (en 0) → precio 0 y advertencia visible «sin tarifa configurada».
- Clase grupal: `price` es por alumno; deuda = price × participantes − pagos.

### 5.5 Pagos y caja

- Estado derivado (`payments.ts`): `pagado = sum(pagos no anulados)`; `PAGADO` si `pagado >= precio`, `SENA` si `0 < pagado < precio`, `PENDIENTE` si 0. Precio 0 → `PAGADO`.
- Pagos nunca se borran: se **anulan** (con AuditLog; en pagos de canchas y ventas de buffet, cualquier rol).
- Cancelar un turno con pagos: se advierte; ADMIN decide anular pagos o dejarlos (saldo a favor del cliente queda informado en su ficha).
- Fecha de caja de un cobro de turno (alquiler, o jugador de clase/Interparque): si el turno es de un día ya pasado, el pago se imputa a **ese día** (`paidAt` = fin del turno); si es de hoy o futuro (seña), al momento del cobro. Cuotas mensuales e inscripciones: siempre al momento del cobro. **Fecha de pago elegida:** al cobrar una deuda desde la ficha del cliente o desde Buffet > «Buscar cliente» (turnos, clases, cuotas, inscripciones, localías y buffet a cuenta), cualquier rol elige la fecha de pago (hoy por defecto, nunca futura); un día pasado entra en la caja de ese día y, si esa caja ya tenía cierre cargado, se avisa. Queda en AuditLog (`paidOn`).
- **Caja** (ADMIN): rango de fechas → total general, subtotal **Canchas** (pagos de turnos + clases + torneos) y subtotal **Buffet**, cada uno desglosado por medio de pago; listado de movimientos.
- **Caja general** (ADMIN, `/caja/general`): un renglón por día con el total automático por medio (efectivo / transferencia / MP). El admin puede cargar el **cierre real** de cada medio; lo que no corrige queda automático. Tabla `CashClose`, cambios en `AuditLog` (`CASH_CLOSE_SET`).

### 5.6 Roles

| Acción                                                       | ADMIN | RECEPCION |
| ------------------------------------------------------------ | ----- | --------- |
| Ver grilla, crear/cancelar turnos, liberar fecha de fijo     | ✅    | ✅        |
| Crear/editar series                                          | ✅    | ✅        |
| Cargar partidos de torneo desde la grilla                    | ✅    | ✅        |
| Armar/editar torneos (datos, inscriptos, estado)             | ✅    | ❌        |
| Registrar pagos                                              | ✅    | ✅        |
| Cargar ventas de buffet / ver las propias del día            | ✅    | ✅        |
| Editar precio de un turno, anular pagos de canchas y ventas  | ✅    | ✅        |
| Anular los pagos al cancelar un turno                        | ✅    | ❌        |
| Fijar el precio de una serie, cambiar la cuota mensual       | ✅    | ❌        |
| Crear, modificar o cancelar una reserva «Anulada»            | ✅    | ❌        |
| Anotar y anular gastos                                       | ✅    | ❌        |
| Editar el catálogo del buffet                                | ✅    | ❌        |
| Caja, caja general, reportes, CSV                            | ✅    | ❌        |
| Config (canchas, horarios, tarifas, usuarios, plantillas…)   | ✅    | ❌        |

**Coordinadora de torneos** (`COORD_TORNEOS`): arma y edita torneos (datos, inscriptos, estado). Su menú es Hoy, Semana, Torneos, Clientes y Precios. El menú de RECEPCION es Hoy, Semana, Buffet, Precios, Clientes, Fijos, Clases y Torneos; el de ADMIN, todas las secciones.

El chequeo de rol se hace **en el servidor** (cada Server Action / route handler), no solo ocultando botones.

### 5.6b Interparque

- Tipo de reserva `INTERPARQUE` (no es un torneo): partido de **2 jugadores** (`capacity` = 2), sin cliente ni profesor. Cada jugador es un participante (`BookingParticipant`) con su deuda: el fijo `precio_interparque` (Config > Tarifas, ADMIN) por jugador y por partido, sin importar la duración. Se cobra al jugar, por jugador, como una clase grupal; el turno no se cobra entero. La deuda entra en la categoría TURNOS. Ocupa cancha y cuenta en la ocupación. No admite repetición semanal.

### 5.7 Torneos

- Los partidos se cargan **desde la grilla** (`createTournamentMatch`, _Nuevo turno_), como una reserva más: ADMIN y RECEPCION. Formatos: `MENSUAL` y `EQUIPOS`. Se busca el torneo por nombre normalizado (espacios, mayúsculas, tildes) dentro del mismo formato o se crea; se amplían sus fechas. Un torneo cancelado no admite partidos. Mismas validaciones que cualquier turno (§5.1, §5.2).
- **Mensual**: la reserva de cancha no cobra nada. La inscripción es **por jugador y categoría** (`TournamentEntry.modality` + `level`: single, doble o doble mixto × primera, intermedia, segunda, tercera). Precios en `Setting` (`precio_torneo_single`, `precio_torneo_doble`, `descuento_torneo_single`); el doble mixto vale lo mismo que el doble. La segunda single en adelante lleva el descuento (`discountPct`, sólo entre singles). Los dobles se inscriben de a pareja (`pairId`, todo o nada, una inscripción y una deuda por jugador). Cada inscripción guarda `listPrice`, `discountPct` y `fee` (snapshot). Los torneos de alta manual vieja (sin formato) conservan la inscripción única `Tournament.entryFee`. **Torneo Master**: es un torneo mensual (`format = MENSUAL`, `Tournament.master = true`) con todo igual (inscripción por categoría, partidos desde la grilla, cobros, bonificación) salvo los precios de inscripción (`precio_master_single`, `precio_master_doble`; el descuento de la segunda single es el mismo `descuento_torneo_single`) y el color en la planilla (violeta `#674EA7`; leyenda y rótulo «Torneo Master»). Se elige al crear el torneo y no se cambia después. **Importar desde la web** (sólo Master, botón en el detalle): lee por Supabase REST (`WEB_SUPABASE_URL` y `WEB_SUPABASE_ANON_KEY`, también en Vercel) las inscripciones activas de la edición `final-master-*` elegida (por defecto la de mayor año) y muestra una vista previa; las categorías se importan tal cual la web (`category` = nombre web, `level` queda null; `modality` SINGLE/DOBLE/DOBLE_MIXTO) y el duplicado es (cliente, categoría). Cada jugador de la web se cruza con `Client.name` ignorando orden, mayúsculas y tildes: coincidencia única preseleccionada (salvo homónimos: si otro jugador de la web, con distinto `player_id`, tiene el mismo nombre, no se sugiere nada y se avisa con la etiqueta «homónimo»); si no, se elige un cliente o se crea uno (sin teléfono), siempre a la vista. Al confirmar el servidor vuelve a leer la web y anota todo en una transacción con precio Master (dobles con `pairId`; descuento de la segunda single en orden de categoría web) y `AuditLog`. `TournamentEntry.externalId` (id del participante, `:1`/`:2` en dobles; único por torneo) hace el import repetible sin duplicar. Una inscripción importada que se borra **vuelve a aparecer** en el próximo import mientras siga activa en la web (para que no vuelva hay que darla de baja allá). Una inscripción manual por nivel (`level`, p. ej. «Single primera») y una importada por categoría web son **categorías distintas** para el control de duplicados (puede quedar el mismo jugador en las dos); el descuento de la segunda single sí cuenta ambas. Vista previa y confirmación usan la misma resolución jugador -> cliente (la elegida o, si no hay, la coincidencia única entre clientes activos que no sea de un homónimo) y el diálogo vuelve a pedir la vista previa con las elecciones actuales cada vez que se cambia una, así lista, contadores y precios salen del plan que se va a aplicar; dos jugadores web que resuelven al mismo cliente comparten descuento y duplicados, y dos jugadores web distintos con el mismo nombre (`player_id` distinto) se crean como dos clientes. Los datos de la web se validan (nombres ≤ 120, categorías ≤ 80, ids de categoría uuid, ids de participante sin «:» y sin repetir): lo inválido se descarta (la vista previa informa cuántas filas no se pudieron leer) o deja la inscripción incompleta. El nombre de un torneo mensual (o Master) no puede repetirse entre los no cancelados, porque la grilla los busca por nombre (reactivar un torneo cancelado también lo verifica; si aun así hubiera dos, la grilla prefiere el no cancelado). **Interparque** no es un torneo: es un tipo de reserva propio (§5.6b).
- **Por equipos**: el torneo tiene **equipos** (`TournamentTeam`: nombre, capitán, tamaño 6 o 4), que se cargan en el detalle o la primera vez que juegan de local desde la grilla. El encuentro ocupa varias canchas consecutivas a la vez (3 por defecto), todo o nada: si una está ocupada no se reserva ninguna y se indica cuál. La **localía** (`precio_equipos_6` / `_4`) queda como deuda del capitán del equipo, por partido (`TournamentEntry.bookingId`), y se cobra también desde la planilla del día. Se cobra **en partes**: un renglón de monto + medio por jugadora (6 o 4 según el equipo, botón «Dividir en N» para partes iguales); se puede cobrar sólo una parte y el resto queda como deuda. Todo o nada: si la suma supera el saldo no se registra ninguno.
- **Liga por equipos** (Liga de Verano / Invierno): torneo por equipos con `Tournament.liga = true`, que se crea desde _Torneos_ (tipo «Liga por equipos»; ADMIN y coordinadora) y no desde la planilla. Precios en `Setting` (_Config > Tarifas_): `precio_liga_partido` ($ 90.000 por defecto) y `precio_liga_inscripcion` ($ 120.000). **Inscripción**: al cargar un equipo queda, por única vez, una inscripción del equipo (`TournamentEntry` con `teamId` y sin `bookingId`) como deuda del capitán, que se debe desde ese momento; el equipo se puede quitar mientras sólo tenga esa inscripción sin pagos (se borra con él). **Partido**: al cargarlo desde la planilla se eligen el equipo local y el **visitante** (`Booking.awayTeamId`), los dos ya cargados en el torneo y distintos; **los dos equipos pagan** `precio_liga_partido` (una inscripción por equipo ligada al partido, deuda de cada capitán, «Partido …» en la ficha), con las mismas reglas que la localía: una vez por equipo y fecha, cobro en partes (6), se cobra también desde la planilla del día y deja de deberse si el partido se cancela. **No hay localía ni club rival**: la liga se juega toda en el club, entre dos equipos del torneo (`teamId` y `awayTeamId` son sólo el primero y el segundo). Los clientes del turno son **los dos capitanes**: la planilla muestra «Equipo 1 vs Equipo 2 (cap. A y B)», el detalle «Clientes (capitanes)» y «Equipos», y el campo «Club rival» no existe (`players` queda vacío). **Importar equipos desde la web** (botón en el detalle de la liga): lee por Supabase REST (las mismas `WEB_SUPABASE_URL` / `WEB_SUPABASE_ANON_KEY` del Master) las tablas `tournaments`, `categories` y `teams` de la web del club; edición por defecto la que está en juego (`status = active`). Cada equipo activo se carga con su categoría, 6 jugadores, su inscripción y `TournamentTeam.externalId` (id de la web; único por torneo: el import es repetible). La web sólo publica el **nombre** del capitán: se cruza con `Client.name` como en el Master (coincidencia única; sin coincidencias se crea el cliente, sin teléfono; con varias, o si la web no trae capitán, hay que elegirlo y mientras tanto ese equipo no se importa). La misma capitana en dos equipos es un solo cliente. Un equipo ya cargado a mano con ese nombre no se duplica; un nombre repetido en otra categoría lleva la categoría entre paréntesis. Vista previa y confirmación arman el mismo plan; `AuditLog` (`TOURNAMENT_WEB_IMPORT`). El nombre de una liga no puede repetirse entre los torneos por equipos no cancelados. **Pasar partidos de otros torneos por equipos** (botón en el detalle de la liga; ADMIN y coordinadora): lista los encuentros confirmados **de hoy en adelante** cargados en torneos por equipos que no son liga y, para cada uno, sugiere el local (mismo nombre de equipo) y el visitante (por el texto del rival) entre los equipos de la liga; se eligen o corrigen a mano y se tildan los que se pasan. Al confirmar, los bloques del encuentro pasan a la liga con local y visitante, la localía vieja queda como el partido del local (conserva sus pagos, con el precio de la liga) y se carga el del visitante; los partidos pasados no se tocan. Todo o nada, `AuditLog` (`MATCH_TOURNAMENT_CHANGE`).
- Armar y editar torneos (datos, inscriptos, estado) es de ADMIN y de la coordinadora de torneos. También sólo ellas pasan un partido de torneo mensual a otro torneo mensual existente (los jugadores del partido tienen que estar inscriptos en el nuevo; se amplían sus fechas; AuditLog `MATCH_TOURNAMENT_CHANGE`). Categoría, jugadores y resultado del partido los edita cualquier rol; los jugadores inscriptos del partido (2 en single; con «Dobles» tildado, 4 en dos parejas: «A / B vs C / D») se pueden elegir al cargarlo o después, al editarlo (se puede reservar el lugar sin jugadores), siempre entre los inscriptos del torneo (AuditLog `MATCH_PLAYERS_SET`). Cancelar un torneo cancela sus turnos futuros y no toca los pasados. Un inscripto con pagos (aun anulados) no se puede eliminar.
- No hay bloqueo masivo de canchas por rango de fechas: se quitó en la v1.4.0 (servicio, pantalla y tests).

### 5.8 Entrenamiento mensual y reserva «Anulada»

- **Entrenamiento con cuota mensual**: serie `CLASE_GRUPAL` con `billing = MENSUAL` y cuota por alumno. Se elige un **plan** (1, 2 o 3 días por semana, escuelita, entrenamiento de menores), cuyo precio se carga en _Config > Cobros_; sin plan se usa la cuota sugerida por defecto.
- **Frecuencia del alumno**: en cada grupo, el ADMIN carga cuántas veces por semana viene cada alumno (1, 2 o 3) y desde qué mes (`StudentPlanChange`, historial por mes, AuditLog `STUDENT_PLAN_SET`). La cuota del alumno pasa a ser el precio del plan «N días por semana» (foto del precio al cargarlo); sin frecuencia paga la cuota del grupo. No se puede cambiar desde un mes pasado que el alumno ya pagó. Si cambia el precio del plan en Config, rige desde este mes (o desde el próximo para quien ya pagó este mes).
- **Cobro desde Clases**: ADMIN y RECEPCION (no la coordinadora de torneos) entran a _Clases_ y ven en cada grupo cuánto debe cada alumno y de qué meses, y cobran desde ahí con la fecha del pago. El total por cobrar de cada grupo lo ve sólo el ADMIN.
- **Reserva «Anulada»** (`ANULADA`). Sirve para bloquear una cancha en un horario (lluvia, mantenimiento, un torneo que ocupa todo un día). Se muestra en **rojo fuerte** y su nombre es la **descripción del motivo**. Sólo un **ADMIN** la crea, modifica o cancela; no lleva cliente ni se cobra, **admite repetición semanal** y **no cuenta** en los reportes de ocupación.

---

## 6. Pantallas

1. **`/login`** — usuario + contraseña.
2. **`/` Grilla del día** (pantalla principal, optimizada para tablet/celular también)
   - Columnas = canchas activas, filas = bloques de 30' según horario del día.
   - Turnos como bloques coloreados por tipo (leyenda), mostrando cliente/profesor, horario y badge de estado de pago.
   - Navegación: ← día → , "Hoy", selector de fecha. Botón «Nuevo turno». Los turnos cancelados se ocultan por defecto («Mostrar cancelados» los muestra). Un alquiler se puede arrastrar a otra cancha u horario (en celular, con pulsación larga).
   - Click en celda libre → diálogo **Nuevo turno**: tipo, cancha, hora inicio, duración (1:00, 1:30, 2:00…), cliente (autocompletar + alta rápida), profesor (clases), precio sugerido, notas, "repetir semanalmente" (convierte en serie).
   - Click en turno → panel **Detalle**: datos, pagos (registrar / anular), cancelar, liberar fecha (si es de serie), ver serie, botón WhatsApp (confirmar/recordar), participantes (grupal).
3. **`/semana`** — vista semanal compacta (7 días × canchas) para ver ocupación y huecos.
4. **`/fijos`** — listado de series (filtros: activas/finalizadas, tipo, cancha, día). Crear / editar desde fecha / dar de baja / ver ocurrencias.
5. **`/clases`** — próximas clases particulares y grupales; gestión de alumnos y cupo en grupales.
6. **`/torneos`** y **`/torneos/[id]`** — lista y detalle: datos, jugadores o equipos agrupados por categoría con su inscripción o localía y estado de pago, y los partidos reservados desde la grilla. Se crean y editan por ADMIN y la coordinadora; los partidos se cargan desde la grilla (§5.7).
7. **`/clientes`** y **`/clientes/[id]`** — búsqueda, alta/edición, distintivo «Profe», historial (turnos, clases, torneos y buffet, filtrable por tipo y por deuda), deuda total, saldo a favor, link WhatsApp.
8. **`/profesores`** — ABM simple + clases de la semana de cada profesor.
9. **`/buffet`** — formulario rápido (artículo, cantidad, precio, medio) con autocompletar de artículos usados antes y «+ Agregar otro artículo» para vender varios de una vez (mismo medio o fiado al mismo cliente; cada artículo queda como renglón propio con el mismo `ticketId`, se anula por renglón y el fiado se cobra junto); listado del día agrupado por venta. ADMIN ve totales y edita el catálogo de artículos; cualquier rol puede anular una venta.
10. **`/caja`** y **`/caja/general`** (ADMIN) — §5.5.
11. **`/reportes`** (ADMIN) — ocupación % por cancha / franja / tipo / día de semana en un rango; recaudación por día/mes; export CSV.
12. **`/config`** (ADMIN) — pestañas: Tarifas, Canchas, Horarios, Cobros (medios de pago y planes de entrenamiento), Usuarios, Plantillas WhatsApp, Datos del club.

Diseño: limpio, alto contraste, botones grandes (uso en recepción con tablet). Colores por tipo consistentes en toda la app. Estados vacíos, loading y errores claros en español. Toasts para confirmaciones.

---

## 7. Fases de implementación (con criterios de aceptación)

> Histórico de la v1.0. Los detalles que cambiaron después (tarifas, torneos, bloqueo masivo) están en §1, §5 y §6, que mandan.

Cada fase termina con: `npm run lint && npm run typecheck && npm test` en verde y un **commit** (`feat: ...`).

### Fase 0 — Scaffolding

- `create-next-app` (TS, Tailwind, App Router, src/, ESLint), Prettier, shadcn/ui init, Vitest, Playwright, Prisma con SQLite (luego migrado a PostgreSQL).
- `.gitignore` (incluye `*.db`, `.env`), `.env.example` (`DATABASE_URL`, `SESSION_SECRET`), `README.md` con instalación.
- ✅ `npm run dev` levanta una página; `npm test` corre un test dummy.

### Fase 1 — Dominio puro + tests

- Implementar `src/domain/*` (§5.1–5.5, whatsapp).
- Tests unitarios exhaustivos: bordes de horario (08:00, 23:00, 20:00 finde), duraciones inválidas (0:30, 1:15), contiguos vs solapados, recurrencia con vigencia/sin fin/cruce de años, prorrateo de franjas, estados de pago, teléfonos AR (`11 1234-5678`, `+54 9 11…`, `0351 15…`).
- ✅ Cobertura de `src/domain` ≥ 95%.

### Fase 2 — Base de datos, seed y auth

- Schema completo + migración inicial + seed (4 canchas, horarios, tarifas de ejemplo, `admin/admin123` y `recepcion/recepcion123` con aviso de cambiar contraseña, plantillas WA).
- Login/logout con iron-session, middleware que protege todo salvo `/login`, helpers `requireUser`/`requireRole`.
- ✅ Tests de integración: login correcto/incorrecto, usuario inactivo no entra, RECEPCION recibe 403 en acción de ADMIN.

### Fase 3 — Turnos simples + grilla del día

- `server/bookings.ts` con transacción y conflictos; Server Actions; grilla del día; diálogo nuevo turno (tipos DIA y CLASE_PARTICULAR primero); detalle; cancelar.
- Clientes: alta rápida y autocompletar.
- ✅ Integración: dos altas solapadas concurrentes → solo una se crea. ✅ No se puede crear fuera de horario ni con duración inválida.

### Fase 4 — Series recurrentes (fijos + clases semanales)

- `server/recurring.ts`: crear con preview de conflictos, materialización + `extendHorizon`, liberar/revertir fecha, editar desde fecha, dar de baja. Pantalla `/fijos`.
- ✅ Integración: liberar una fecha deja la cancha libre para un turno del día; editar serie no toca ocurrencias pagadas; materialización idempotente.

### Fase 5 — Clases (profesores, grupales con cupo)

- ABM profesores, participantes de grupales (no exceder cupo), `/clases`, `/profesores`.

### Fase 6 — Torneos

- ABM torneo, inscriptos, bloqueo masivo con preview de conflictos, `/torneos`.

### Fase 7 — Precios y pagos

- `/config` tarifas; precio sugerido en el alta; registrar/anular pagos (turno, participante, inscripción); badges de estado en grilla; deuda en ficha de cliente.

### Fase 8 — Buffet + Caja

- `/buffet` y `/caja` con separación Canchas vs Buffet y por medio de pago.

### Fase 9 — Reportes, WhatsApp, Config restante

- `/reportes` + CSV; botones WhatsApp con plantillas (variables `{cliente}`, `{fecha}`, `{hora}`, `{cancha}`, `{tipo}`, `{precio}`); config de canchas/horarios/usuarios/plantillas; `/semana`.

### Fase 10 — Calidad y release 1.0

- Playwright e2e de flujos críticos: login → crear turno del día → cobrar → ver en caja; crear fijo → liberar fecha → reservar ese hueco; RECEPCION no ve caja.
- Script `backup` (copia fechada de `dev.db` a `backups/`) + doc de restore.
- README: instalación, uso en red local (`next start -H 0.0.0.0`), backup, cambio de contraseñas, migrar a Postgres.
- `CHANGELOG.md`, tag `v1.0.0`.

---

## 8. Definición de "v1.0 estable" (histórico, tag `v1.0.0`)

- [ ] `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e` pasan sin errores ni warnings relevantes.
- [ ] Imposible crear dos turnos solapados en la misma cancha (verificado por test de concurrencia).
- [ ] Imposible crear turnos fuera de horario o con duración inválida (validación en servidor).
- [ ] Todas las acciones de ADMIN rechazan a RECEPCION en el servidor (tests).
- [ ] Ningún dinero se pierde: pagos y ventas solo se anulan, todo queda en AuditLog; caja = suma exacta de pagos + buffet no anulados (test).
- [ ] Series recurrentes: materialización idempotente, liberar/editar/baja sin efectos colaterales (tests).
- [ ] Flujos críticos e2e verdes.
- [ ] La app funciona desde el celular en la red local.
- [ ] README completo, backup documentado, tag `v1.0.0`.

---

## Actualización: grupos de clase, profesor sin costo, canchas

- **Grupos de clase** (pestaña Clases, solo grupales): un grupo = varias series (día × cancha) con una mensualidad, un roster de alumnos y cobro mensual. Alta/edición/baja y alumnos: ADMIN; RECEPCION ve y cobra. Las reservas del grupo no se editan sueltas ni se les cargan alumnos desde la grilla.
- **Profesor «sin costo de cancha»** (`Coach.freeCourt`, solo ADMIN): sus clases particulares quedan en $0; al quitarlo vuelven a tarifa.
- **Turno fijo con cancha ocupada**: si otra cancha está libre en toda la serie, se pregunta si reservar ahí.
- **Intercambio de canchas**: al arrastrar un turno sobre otro (misma fecha), si ambos entran, se pregunta «¿Intercambiar canchas?» (`BOOKING_SWAP_COURTS` en auditoría).
- **Deuda de localía de equipos**: cuenta desde el día del partido; antes figura como «a cobrar».
- **Resultado del partido** (torneo mensual): campo propio `Booking.result`, botón «Cargar resultado» en el detalle; se ve debajo en la planilla.
- Color de clase grupal: verde medio `#93C47D`.
