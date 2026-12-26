"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/server/action";
import { updateBooking } from "@/server/bookings";
import {
  otherDebtForBooking,
  registerPayment,
  registerPayments,
  voidPayment,
} from "@/server/payments";

function refresh() {
  revalidatePath("/");
  revalidatePath("/clases");
  revalidatePath("/torneos");
  revalidatePath("/clientes");
  revalidatePath("/caja");
}

export async function registerPaymentAction(
  input: unknown,
): Promise<ActionResult<{ cashClosed: boolean }>> {
  const r = await run(async (actor) => {
    const p = await registerPayment(actor, input);
    return { cashClosed: p.cashClosed };
  });
  if (r.ok) refresh();
  return r;
}

/** Cobro en varios medios a la vez (una parte en efectivo y otra en Mercado Pago, por ejemplo). */
export async function registerPaymentsAction(
  input: unknown,
): Promise<ActionResult<{ cashClosed: boolean }>> {
  const r = await run(async (actor) => {
    const p = await registerPayments(actor, input);
    return { cashClosed: p.cashClosed };
  });
  if (r.ok) refresh();
  return r;
}

export async function voidPaymentAction(paymentId: string, reason?: string): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await voidPayment(actor, paymentId, reason);
    return undefined;
  });
  if (r.ok) refresh();
  return r;
}

export async function updateBookingPriceAction(
  bookingId: string,
  price: number,
): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await updateBooking(actor, { id: bookingId, price });
    return undefined;
  });
  if (r.ok) refresh();
  return r;
}

/** Aviso «Deuda activa»: lo que debe el cliente del turno sin contar ese turno. */
export async function otherDebtAction(
  bookingId: string,
): Promise<ActionResult<{ clientName: string; debt: number } | null>> {
  return run((actor) => otherDebtForBooking(actor, bookingId));
}
