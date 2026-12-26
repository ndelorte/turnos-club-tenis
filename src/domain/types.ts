/** Enums y tipos compartidos (las "enums" son strings: SQLite no tiene enums nativos). */

export const BOOKING_TYPES = [
  "FIJO",
  "DIA",
  "CLASE_PARTICULAR",
  "CLASE_GRUPAL",
  "TORNEO_EQUIPOS",
  "TORNEO_SINGLE_DOBLE",
  "ANULADA",
  "INTERPARQUE",
] as const;
export type BookingType = (typeof BOOKING_TYPES)[number];

export const SERIES_TYPES = ["FIJO", "CLASE_PARTICULAR", "CLASE_GRUPAL", "ANULADA"] as const;
export type SeriesType = (typeof SERIES_TYPES)[number];

export const BOOKING_STATUSES = ["CONFIRMADO", "CANCELADO", "LIBERADO"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const ROLES = ["ADMIN", "RECEPCION", "COORD_TORNEOS"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: "Administrador",
  RECEPCION: "Recepción",
  COORD_TORNEOS: "Coordinadora de torneos",
};

/** Quién arma y edita torneos (inscripciones, bloqueos, estado); el resto sólo los ve. */
export const canManageTournaments = (role: Role) => role === "ADMIN" || role === "COORD_TORNEOS";

/** Quién ve la campanita de avisos y puede cargar alertas de lugar libre. */
export const NOTIFICATION_ROLES = ["ADMIN", "COORD_TORNEOS"] as const satisfies readonly Role[];
export const canSeeNotifications = (role: Role) =>
  (NOTIFICATION_ROLES as readonly Role[]).includes(role);

/** Planes de entrenamiento (cuota mensual por alumno); el precio de cada uno se edita en Config. */
export const TRAINING_PLANS = [
  { key: "1dia", label: "1 día por semana", setting: "plan_1dia" },
  { key: "2dias", label: "2 días por semana", setting: "plan_2dias" },
  { key: "3dias", label: "3 días por semana", setting: "plan_3dias" },
  { key: "escuelita", label: "Escuelita", setting: "plan_escuelita" },
  { key: "menores", label: "Entrenamiento menores", setting: "plan_menores" },
] as const;
export type TrainingPlanKey = (typeof TRAINING_PLANS)[number]["key"];

/** Plan que corresponde a cada frecuencia semanal de un alumno (1, 2 o 3 veces por semana). */
export const TIMES_PER_WEEK_PLANS = {
  1: TRAINING_PLANS[0],
  2: TRAINING_PLANS[1],
  3: TRAINING_PLANS[2],
} as const;
export const TIMES_PER_WEEK = [1, 2, 3] as const;

export const PAYMENT_METHODS = ["EFECTIVO", "TRANSFERENCIA", "MERCADOPAGO"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ["PENDIENTE", "SENA", "PAGADO"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const TOURNAMENT_KINDS = ["EQUIPOS", "SINGLE", "DOBLE"] as const;
export type TournamentKind = (typeof TOURNAMENT_KINDS)[number];

export const BILLING_TYPES = ["POR_TURNO", "MENSUAL"] as const;
export type BillingType = (typeof BILLING_TYPES)[number];

export const BOOKING_TYPE_LABELS: Record<BookingType, string> = {
  FIJO: "Fijo",
  DIA: "Turno del día",
  CLASE_PARTICULAR: "Clase particular",
  CLASE_GRUPAL: "Clase grupal",
  TORNEO_EQUIPOS: "Torneo por equipos",
  TORNEO_SINGLE_DOBLE: "Torneo mensual",
  ANULADA: "Anulada",
  INTERPARQUE: "Interparque",
};

/** Tipos donde cada participante paga su parte por separado (clase grupal e Interparque). */
export const PER_PARTICIPANT_TYPES: readonly string[] = ["CLASE_GRUPAL", "INTERPARQUE"];
export const hasParticipants = (type: string) => PER_PARTICIPANT_TYPES.includes(type);

/** Jugadores de un partido de Interparque (cada uno paga el fijo). */
export const INTERPARQUE_PLAYERS = 2;

/** Categorías de gastos del club. */
export const EXPENSE_CATEGORIES = [
  { key: "SUELDOS", label: "Sueldos" },
  { key: "MERCADERIA_BUFFET", label: "Mercadería del buffet" },
  { key: "MANTENIMIENTO", label: "Mantenimiento" },
  { key: "SERVICIOS", label: "Servicios" },
  { key: "OTROS", label: "Otros" },
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]["key"];
export const EXPENSE_CATEGORY_LABELS = Object.fromEntries(
  EXPENSE_CATEGORIES.map((c) => [c.key, c.label]),
) as Record<ExpenseCategory, string>;

/** Medios habilitados por defecto (la planilla del club sólo usa efectivo y Mercado Pago). */
export const DEFAULT_ENABLED_METHODS: PaymentMethod[] = ["EFECTIVO", "MERCADOPAGO"];

export const PAYMENT_METHOD_SHORT: Record<PaymentMethod, string> = {
  EFECTIVO: "EF",
  TRANSFERENCIA: "TR",
  MERCADOPAGO: "MP",
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  EFECTIVO: "Efectivo",
  TRANSFERENCIA: "Transferencia",
  MERCADOPAGO: "Mercado Pago",
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  PENDIENTE: "Pendiente",
  SENA: "Seña",
  PAGADO: "Pagado",
};

/** Error de dominio con código estable (los servicios lo re-lanzan con detalles). */
export class DomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

/** Formatos de torneo que se cargan partido a partido desde la grilla. */
/** Categorías del torneo mensual: modalidad + nivel (12 en total). */
export const TOURNAMENT_MODALITIES = ["SINGLE", "DOBLE", "DOBLE_MIXTO"] as const;
export type TournamentModality = (typeof TOURNAMENT_MODALITIES)[number];
export const TOURNAMENT_LEVELS = ["PRIMERA", "INTERMEDIA", "SEGUNDA", "TERCERA"] as const;
export type TournamentLevel = (typeof TOURNAMENT_LEVELS)[number];

export const MODALITY_LABELS: Record<TournamentModality, string> = {
  SINGLE: "Single",
  DOBLE: "Doble",
  DOBLE_MIXTO: "Doble mixto",
};
export const LEVEL_LABELS: Record<TournamentLevel, string> = {
  PRIMERA: "primera",
  INTERMEDIA: "intermedia",
  SEGUNDA: "segunda",
  TERCERA: "tercera",
};

/** Texto de una categoría, ej. «Single primera», «Doble mixto intermedia». */
export function categoryLabel(modality: TournamentModality, level: TournamentLevel): string {
  return `${MODALITY_LABELS[modality]} ${LEVEL_LABELS[level]}`;
}

export const MATCH_FORMATS = ["MENSUAL", "EQUIPOS"] as const;
export type MatchFormat = (typeof MATCH_FORMATS)[number];

export const MATCH_FORMAT_LABELS: Record<MatchFormat, string> = {
  MENSUAL: "Torneo mensual",
  EQUIPOS: "Torneo por equipos",
};

/** Color del torneo mensual. */
export const MENSUAL_COLOR = "#38761D";

/** Color de la leyenda y del torneo Master (mismo formato MENSUAL, otros precios). */
export const MASTER_COLOR = "#674EA7";
export const MASTER_LABEL = "Torneo Master";

/** Color que recibe un torneo nuevo de cada formato (EQUIPOS: sin color propio, usa el del tipo). */
export const MATCH_FORMAT_COLORS: Record<MatchFormat, string | null> = {
  MENSUAL: MENSUAL_COLOR,
  EQUIPOS: null,
};

/**
 * Rótulo de un turno: si pertenece a un torneo con formato (partidos cargados desde la grilla) es el
 * nombre del formato ("Torneo mensual", "Torneo por equipos"); si no, el del tipo de turno.
 */
export function bookingTypeLabel(
  type: string,
  tournamentFormat?: string | null,
  tournamentMaster?: boolean | null,
): string {
  if (tournamentFormat === "INTERPARQUE") return "Interparque"; // torneos viejos cargados como formato
  if (tournamentFormat === "MENSUAL" && tournamentMaster) return MASTER_LABEL;
  if (tournamentFormat && (MATCH_FORMATS as readonly string[]).includes(tournamentFormat))
    return MATCH_FORMAT_LABELS[tournamentFormat as MatchFormat];
  return BOOKING_TYPE_LABELS[type as BookingType] ?? type;
}
