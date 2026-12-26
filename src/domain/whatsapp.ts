/** Normaliza un teléfono argentino al formato internacional para wa.me (54 9 + área + número). */
export function normalizeArPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let n = raw.replace(/\D/g, "");
  if (!n) return null;
  if (n.startsWith("00")) n = n.slice(2);

  if (n.startsWith("54")) {
    let rest = n.slice(2);
    if (rest.startsWith("9")) {
      rest = rest.slice(1);
    }
    return finish(rest);
  }
  return finish(n);
}

function finish(national: string): string | null {
  let n = national;
  if (n.startsWith("0")) n = n.slice(1);

  if (n.length === 8) {
    n = "11" + n; // número local de 8 dígitos: se asume AMBA
  } else if (n.length === 10 && n.startsWith("15")) {
    n = "11" + n.slice(2); // "15 1234-5678"
  } else if (n.length === 12) {
    // área + "15" + número local  (ej. 351 15 612 3456 / 11 15 1234 5678)
    const areaLens = n.startsWith("11") ? [2] : [3, 4, 2];
    let found = false;
    for (const a of areaLens) {
      if (n.slice(a, a + 2) === "15") {
        n = n.slice(0, a) + n.slice(a + 2);
        found = true;
        break;
      }
    }
    if (!found) return null;
  }
  if (n.length !== 10 || n.startsWith("0")) return null;
  return "549" + n;
}

export interface TemplateVars {
  cliente?: string;
  fecha?: string;
  hora?: string;
  cancha?: string;
  tipo?: string;
  precio?: string;
  monto?: string;
}

/** Reemplaza {cliente}, {fecha}, {hora}, {cancha}, {tipo}, {precio}, {monto}. Variables desconocidas quedan igual. */
export function renderTemplate(template: string, vars: TemplateVars): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => {
    const v = (vars as Record<string, string | undefined>)[key];
    return v === undefined ? whole : v;
  });
}

export function buildWhatsAppLink(
  phone: string | null | undefined,
  template: string,
  vars: TemplateVars,
): string | null {
  const normalized = normalizeArPhone(phone);
  if (!normalized) return null;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(renderTemplate(template, vars))}`;
}

export const WA_TEMPLATE_KEYS = ["wa_confirmacion", "wa_recordatorio", "wa_deuda"] as const;

export const DEFAULT_WA_TEMPLATES: Record<(typeof WA_TEMPLATE_KEYS)[number], string> = {
  wa_confirmacion:
    "Hola {cliente}! Te confirmamos tu turno ({tipo}) el {fecha} a las {hora} en la {cancha}. Valor: {precio}. ¡Te esperamos!",
  wa_recordatorio:
    "Hola {cliente}! Te recordamos tu turno de {tipo} el {fecha} a las {hora} en la {cancha}. ¡Hasta pronto!",
  wa_deuda:
    "Hola {cliente}! Te recordamos que tenés un saldo pendiente de {monto} en el club. ¡Gracias!",
};
