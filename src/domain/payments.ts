import { PaymentStatus } from "./types";

export interface PaymentLike {
  amount: number;
  voided: boolean;
}

/**
 * Nota del «pago» de $0 que deja registrada una inscripción de torneo bonificada (regalada): la
 * inscripción queda cobrada sin entrar plata.
 */
export const WAIVER_NOTE = "Inscripción bonificada (sin cargo)";

export const isWaiver = (p: { amount: number; notes?: string | null }) =>
  p.amount === 0 && (p.notes ?? "").startsWith(WAIVER_NOTE);

/** Suma de pagos no anulados. */
export function sumActive(payments: PaymentLike[]): number {
  return payments.reduce((acc, p) => (p.voided ? acc : acc + p.amount), 0);
}

/** PAGADO si pagado >= precio (o precio 0), SENA si 0 < pagado < precio, PENDIENTE si 0. */
export function paymentStatus(price: number, paid: number): PaymentStatus {
  if (price <= 0) return "PAGADO";
  if (paid >= price) return "PAGADO";
  if (paid > 0) return "SENA";
  return "PENDIENTE";
}

export function paymentStatusFor(price: number, payments: PaymentLike[]): PaymentStatus {
  return paymentStatus(price, sumActive(payments));
}

export function debt(price: number, paid: number): number {
  return Math.max(0, price - paid);
}

/** Saldo a favor (pagó de más, p. ej. turno cancelado con pagos que no se anularon). */
export function credit(price: number, paid: number): number {
  return Math.max(0, paid - price);
}

/** Clase grupal: price es por alumno -> total adeudado = price × participantes. */
export function groupTotalDue(pricePerStudent: number, participants: number): number {
  return pricePerStudent * Math.max(0, participants);
}

/** Reparte `total` en `n` partes enteras (pesos) iguales; el resto va a las primeras. */
export function splitEven(total: number, n: number): number[] {
  if (n < 1) return [];
  const t = Math.max(0, total);
  const base = Math.floor(t / n);
  const rest = t - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rest ? 1 : 0));
}
