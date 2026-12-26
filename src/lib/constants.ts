import type { PaymentStatus } from "@/domain/types";

export const PAYMENT_BADGE: Record<PaymentStatus, "danger" | "warning" | "success"> = {
  PENDIENTE: "danger",
  SENA: "warning",
  PAGADO: "success",
};
