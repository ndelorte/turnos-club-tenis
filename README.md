# Organizador de Turnos

Sistema web interno para administrar un club de tenis: turnos de 4 canchas, abonos semanales, clases, torneos, cobros, buffet y caja. Reemplaza una planilla de Google Sheets: impide reservar dos veces la misma cancha y lleva la cuenta de quién debe qué.

> Versión publicada de un sistema real en uso en un club. Se publica **sin el historial de commits** y con **datos ficticios**: los nombres, horarios y artículos de ejemplo y de las capturas son inventados.

![Planilla del día con turnos, clases, torneos y estado de pago](docs/capturas/grilla-escritorio.png)

| Cobro de un turno                                                                               | Torneo por categorías                                                                  |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| ![Detalle de un turno con seña y formulario de cobro](docs/capturas/turno-cobro-escritorio.png) | ![Inscriptos de un torneo con descuentos y pagos](docs/capturas/torneo-escritorio.png) |

| Caja del día                                                                                  | Planilla en el celular                                          | Ficha y deuda de un cliente                                                                 |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| ![Totales por rubro y medio de pago, gastos y movimientos](docs/capturas/caja-escritorio.png) | ![Planilla en pantalla chica](docs/capturas/grilla-celular.png) | ![Deuda desglosada por turnos, clases, torneos y buffet](docs/capturas/cliente-celular.png) |

## Funciones principales

- **Planilla del día y vista semanal**: alta, edición, arrastrar para mover o intercambiar canchas, estado de pago a la vista.
- **Turnos fijos y clases semanales**: series con fecha de inicio y fin; se puede liberar una fecha, editar desde una fecha o dar de baja sin tocar lo ya cobrado.
- **Clases grupales** con cupo, cuota mensual por alumno e historial de precios.
- **Torneos** mensuales (inscripción por categoría, parejas, descuentos) y por equipos (varias canchas a la vez, todo o nada).
- **Liga por equipos**: inscripción única por equipo y partidos que pagan los dos equipos. Los equipos y los inscriptos del torneo Master se pueden importar desde la base de la web del club (opcional, `WEB_SUPABASE_URL` y `WEB_SUPABASE_ANON_KEY`), con vista previa y sin duplicar al repetir.
- **Cobros** parciales y en varios medios, deuda por cliente, buffet con ventas fiadas, gastos y cierre de caja.
- **Reportes** de ocupación y recaudación con exportación a CSV, y mensajes de WhatsApp prearmados.
- **Tres roles**: administración, recepción y coordinación de torneos.

## Tecnologías

Next.js 15 (App Router, Server Actions) · React 19 · TypeScript estricto · PostgreSQL · Prisma 6 · Zod · iron-session + bcryptjs · Tailwind 4 + Radix · Vitest · Playwright. Preparado para Vercel + Neon.

## Arquitectura

```
src/domain/      reglas puras (horarios, solapamientos, recurrencia, precios, pagos): sin Prisma ni Next
src/server/      servicios transaccionales: verifican el rol, aplican las reglas y escriben en la base
src/app/         pantallas; las Server Actions exigen sesión y llaman a un servicio
src/components/  interfaz (planilla, diálogos, formularios de cobro)
prisma/          modelo de datos, migraciones y datos iniciales
scripts/         backup, restauración, migración segura e importación desde planilla
tests/           unit/ · integration/ (contra Postgres real) · e2e/ (Playwright)
```

Las reglas de negocio están en [`docs/PLAN.md`](docs/PLAN.md) y los principales cambios en [`CHANGELOG.md`](CHANGELOG.md). `docs/migraciones-sqlite/` conserva las migraciones de la primera versión, que usaba SQLite.

## Cómo correrlo

Requisitos: Node 22 o superior y PostgreSQL. Con Docker:

```bash
docker run --name turnos-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 -d postgres:17
until docker exec turnos-pg pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
docker exec turnos-pg createdb -U postgres turnos_dev
docker exec turnos-pg createdb -U postgres turnos_test
```

Después:

```bash
cp .env.example .env     # antes de instalar: Prisma lo registra al generar el cliente. Cambiar SESSION_SECRET
npm ci
npm run db:deploy        # migraciones
npm run db:seed          # canchas, horarios, tarifas y usuarios de ejemplo
npm run import:planilla -- docs/migracion/planilla-ejemplo.json --coach-grupal "Profe Clara"   # datos ficticios
npm run dev              # http://localhost:3000
```

Usuarios **solo para desarrollo**: `admin` / `admin123` y `recepcion` / `recepcion123`. En producción el seed no los crea: exige una contraseña propia de 12 caracteres o más para el único administrador.

## Tests

```bash
npm run lint && npm run typecheck
npm test                 # unitarios e integración
npm run test:cov         # con cobertura de src/domain (umbral: 95%)
npx playwright install chromium && npm run test:e2e
```

Cada archivo de integración crea su propio schema en la base de tests y lo borra al terminar. Los tests se niegan a correr si apuntan al mismo host que la base de desarrollo. La integración continua corre lint, typecheck y `npm test` con un Postgres descartable.

## Decisiones técnicas

- **Sin turnos superpuestos, con doble garantía.** El servicio busca conflictos dentro de una transacción con un candado consultivo de Postgres (`writeTx` en `src/server/db.ts`). Además, una restricción `EXCLUDE USING gist` en la base rechaza el solapamiento aunque alguien saltee el servicio.
- **La concurrencia se prueba con procesos separados.** `tests/integration/concurrency.test.ts` lanza varios procesos de Node a la vez: de 8 altas solapadas entra una, y de 4 cobros completos del mismo turno entra uno.
- **La plata no se borra.** Pagos, ventas y gastos se anulan y las acciones quedan en `AuditLog`. El estado de un turno (pendiente, seña, pagado) se calcula a partir de sus pagos.
- **Roles verificados en el servidor.** Las operaciones exclusivas de administración y el armado de torneos comprueban el rol en cada servicio; ahí, ocultar un botón es solo comodidad. `tests/integration/admin-only.test.ts` recorre una tabla de operaciones exclusivas de administración.
- **Fechas y dinero simples.** Los turnos guardan fecha `YYYY-MM-DD` y minutos desde medianoche, para evitar errores de zona horaria. Los importes son enteros en pesos.
- **Series como turnos concretos.** Los fijos generan un turno por fecha, con clave única `[seriesId, date]`: volver a generar no duplica y cada fecha se puede cobrar o liberar por separado.
- **Backups restaurables.** `npm run backup` guarda una foto consistente de las tablas; `npm run restore` solo acepta una base vacía con el mismo esquema. La ida y vuelta tiene tests.
- **Login con límite de intentos** guardado en la base, para que valga entre instancias. Cada intento se anota antes de comparar la contraseña: si se anotara después, una ráfaga simultánea pasaría entera. `tests/integration/login-action.test.ts` lo comprueba.

## Limitaciones conocidas

- La cuota impaga de un grupo sin cancha deja de figurar como deuda al cambiar el mes. Está documentado con un test marcado `it.fails` en `tests/integration/review-hipotesis.test.ts`.
- La coordinación de torneos ve menos menú que recepción, pero en el servidor las ventas de buffet, los cobros y los turnos fijos solo exigen sesión iniciada, no un rol.
- Es solo para el personal: no hay reservas online ni pasarela de pagos.

## Qué aprendí

- **Chequear y después guardar no alcanza.** Si dos personas reservan la misma cancha a la vez, las dos pueden ver el horario libre. Hacen falta un candado en la transacción y una restricción en la propia base que rechace el solapamiento.
- **La plata no se borra.** Anular un pago y registrar quién lo hizo y cuándo permite reconstruir la caja; borrarlo, no.
- **Cambiar de base cambia más que la conexión.** El sistema empezó en SQLite y pasó a PostgreSQL para funcionar en la nube, y hubo que repensar cómo se manejan las escrituras simultáneas.
- **Un backup sirve si se puede restaurar.** Por eso la ida y vuelta, copia y restauración, tiene tests.

## Desarrollo con IA

El sistema se desarrolló con asistencia de IA (Claude Code); todos los commits de desarrollo del repositorio original la registran como coautora. `CLAUDE.md` contiene las convenciones que siguió.

## Licencia

[MIT](LICENSE)
