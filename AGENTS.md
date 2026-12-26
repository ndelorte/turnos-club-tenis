# Organizador de Turnos

Sistema interno (staff) para turnos de 4 canchas de tenis. Plan completo y reglas de negocio: `docs/PLAN.md` (fuente de verdad).

## Convenciones

- Next.js App Router + TS estricto + Prisma/PostgreSQL (Neon, desplegado en Vercel) + Tailwind/shadcn. UI y mensajes en español (es-AR).
- Fechas de turno: `date` "YYYY-MM-DD" + `startMin`/`endMin` en minutos. Nunca `Date` para horarios de turno.
- Dinero: `Int` en ARS, sin centavos.
- Reglas de negocio solo en `src/domain` (puro, testeado) y `src/server` (transaccional). Server Actions: Zod + rol + llamar servicio.
- Chequeo de rol siempre en el servidor.
- Pagos y ventas de buffet nunca se borran: se anulan (`voided`) y se registra en `AuditLog`.
- Antes de commitear: `npm run lint && npm run typecheck && npm test`.
