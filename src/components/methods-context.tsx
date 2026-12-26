"use client";

import { createContext, useContext } from "react";
import type { PaymentMethod } from "@/domain/types";
import { PAYMENT_METHODS } from "@/domain/types";

const Ctx = createContext<PaymentMethod[]>([...PAYMENT_METHODS]);

/** Medios de pago habilitados para NUEVOS cobros/ventas (se valida también en el servidor). */
export function MethodsProvider({
  methods,
  children,
}: {
  methods: PaymentMethod[];
  children: React.ReactNode;
}) {
  return <Ctx.Provider value={methods}>{children}</Ctx.Provider>;
}

export function useEnabledMethods(): PaymentMethod[] {
  return useContext(Ctx);
}
