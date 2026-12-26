const ars = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 0,
});

/** Enteros de ARS -> "$ 12.500" */
export function formatARS(amount: number): string {
  return ars.format(amount).replace(/\s/g, " ");
}

/** Texto -> entero de ARS o null (acepta "12.500", "12500", "$ 12.500"). */
export function parseARS(text: string): number | null {
  const digits = text.replace(/[^\d]/g, "");
  if (!digits) return null;
  return Number(digits);
}

/** Texto del importe de un bloque: "Debe $ X", "$ pagado de $ total", "$ total ✓" o nada si no hay precio. */
export function amountLabel(b: { due: number; paid: number }): string | null {
  if (b.due <= 0 && b.paid <= 0) return null;
  if (b.due <= 0) return formatARS(b.paid);
  if (b.paid <= 0) return `Debe ${formatARS(b.due)}`;
  if (b.paid >= b.due) return `${formatARS(b.due)} ✓`;
  return `${formatARS(b.paid)} de ${formatARS(b.due)}`;
}
