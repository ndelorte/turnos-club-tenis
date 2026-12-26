import type { Role } from "@/domain/types";

export interface NavItem {
  href: string;
  label: string;
  roles?: Role[];
  /** Va en la barra inferior del celular; el resto queda en «Más». */
  primary?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Hoy", primary: true },
  { href: "/semana", label: "Semana" },
  { href: "/fijos", label: "Fijos" },
  { href: "/clases", label: "Clases" },
  { href: "/profesores", label: "Profesores" },
  { href: "/torneos", label: "Torneos" },
  { href: "/clientes", label: "Clientes", primary: true },
  { href: "/buffet", label: "Buffet", primary: true },
  { href: "/precios", label: "Precios" },
  { href: "/caja", label: "Caja", roles: ["ADMIN"] },
  { href: "/reportes", label: "Reportes", roles: ["ADMIN"] },
  { href: "/config", label: "Config", roles: ["ADMIN"] },
];

/** Menú de recepción: sólo estas secciones y en este orden (pedido del dueño). */
const RECEPCION_ORDER = [
  "/",
  "/semana",
  "/buffet",
  "/precios",
  "/clientes",
  "/fijos",
  "/clases",
  "/torneos",
];

/** Coordinadora de torneos: torneos, clientes y las planillas del día y de la semana (sin caja ni buffet). */
const COORD_ORDER = ["/", "/semana", "/torneos", "/clientes", "/precios"];

/** Ítems visibles para un rol, en el orden en que se muestran. */
export function navItemsFor(role: Role): NavItem[] {
  if (role === "RECEPCION")
    return RECEPCION_ORDER.flatMap((href) => NAV_ITEMS.filter((i) => i.href === href));
  if (role === "COORD_TORNEOS")
    return COORD_ORDER.flatMap((href) => NAV_ITEMS.filter((i) => i.href === href));
  return NAV_ITEMS.filter((i) => !i.roles || i.roles.includes(role));
}
