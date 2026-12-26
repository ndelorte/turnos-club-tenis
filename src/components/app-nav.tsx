"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, CalendarDays, Coffee, Ellipsis, LogOut, UserRound, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Role } from "@/domain/types";
import { navItemsFor } from "./nav-config";
import { logoutAction } from "@/app/login/actions";

const ICONS: Record<string, LucideIcon> = {
  "/": CalendarDays,
  "/buffet": Coffee,
  "/clientes": Users,
};

// Orden fijo de la barra inferior del celular: lo que más se usa en el mostrador y en el buffet.
const MOBILE_ORDER = ["/", "/buffet", "/clientes"];

export function AppNav({
  role,
  userName,
  clubName,
  unread = null,
}: {
  role: Role;
  userName: string;
  clubName: string;
  /** Avisos sin leer; `null` = el rol no recibe avisos (no se muestra la campanita). */
  unread?: number | null;
}) {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const items = navItemsFor(role);
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));
  const primary = MOBILE_ORDER.flatMap((href) => items.filter((i) => i.href === href));
  const more = items.filter((i) => !MOBILE_ORDER.includes(i.href));
  const moreActive = more.some((i) => isActive(i.href)) || pathname.startsWith("/cuenta");

  return (
    <>
      <header className="sticky top-0 z-30 border-b bg-card/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] items-center gap-2 px-3 py-2">
          <Link href="/" className="shrink-0 text-base font-bold text-primary">
            {clubName}
          </Link>
          {/* sm en adelante: barra superior. El nombre del usuario sólo aparece desde lg para no tapar ítems. */}
          <nav
            className="hidden min-w-0 flex-1 gap-1 overflow-x-auto [mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] sm:flex"
            aria-label="Principal"
          >
            {items.map((i) => {
              const active = isActive(i.href);
              return (
                <Link
                  key={i.href}
                  href={i.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium pointer-coarse:py-3",
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent",
                  )}
                >
                  {i.label}
                </Link>
              );
            })}
          </nav>
          {unread !== null && (
            <Button
              asChild
              variant="ghost"
              size="icon"
              className={cn("relative ml-auto shrink-0", pathname === "/avisos" && "bg-accent")}
            >
              <Link
                href="/avisos"
                aria-current={pathname === "/avisos" ? "page" : undefined}
                aria-label={unread > 0 ? `Avisos (${unread} sin leer)` : "Avisos"}
                title="Avisos"
              >
                <Bell />
                {unread > 0 && (
                  <span
                    aria-hidden
                    className="absolute -right-0.5 -top-0.5 flex min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-xs font-semibold leading-5 text-destructive-foreground"
                  >
                    {unread > 9 ? "9+" : unread}
                  </span>
                )}
              </Link>
            </Button>
          )}
          <Link
            href="/cuenta"
            className="ml-auto hidden shrink-0 text-sm text-muted-foreground hover:underline lg:block"
          >
            {userName}
          </Link>
          {/* Tablet: sin lugar para el nombre, un ícono lleva a Mi cuenta y dice quién está conectado. */}
          <Button
            asChild
            variant="ghost"
            size="icon"
            className="ml-auto hidden shrink-0 sm:inline-flex lg:hidden"
          >
            <Link href="/cuenta" aria-label={`Mi cuenta (${userName})`} title={userName}>
              <UserRound />
            </Link>
          </Button>
          <form action={logoutAction} className="hidden sm:block">
            <Button type="submit" variant="ghost" size="sm" aria-label="Salir">
              <LogOut /> <span className="hidden lg:inline">Salir</span>
            </Button>
          </form>
        </div>
      </header>

      {/* Celular: barra inferior fija con Hoy · Buffet · Clientes · Más. */}
      <nav
        className="fixed inset-x-0 bottom-0 z-30 border-t bg-card pb-[env(safe-area-inset-bottom)] sm:hidden"
        aria-label="Principal"
      >
        <ul className="grid grid-cols-4">
          {primary.map((i) => {
            const active = isActive(i.href);
            const Icon = ICONS[i.href];
            return (
              <li key={i.href}>
                <Link
                  href={i.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex h-[var(--bottom-nav-h)] flex-col items-center justify-center gap-0.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  {Icon && <Icon className="size-5" aria-hidden />}
                  {i.label}
                </Link>
              </li>
            );
          })}
          <li>
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen(true)}
              className={cn(
                "flex h-[var(--bottom-nav-h)] w-full flex-col items-center justify-center gap-0.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                moreActive ? "text-primary" : "text-muted-foreground",
              )}
            >
              <Ellipsis className="size-5" aria-hidden />
              Más
            </button>
          </li>
        </ul>
      </nav>

      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent className="bottom-0 top-auto translate-y-0 rounded-b-none sm:hidden">
          <DialogHeader>
            <DialogTitle>Más secciones</DialogTitle>
          </DialogHeader>
          <ul className="grid grid-cols-2 gap-2">
            {more.map((i) => (
              <li key={i.href}>
                <Link
                  href={i.href}
                  onClick={() => setMoreOpen(false)}
                  aria-current={isActive(i.href) ? "page" : undefined}
                  className={cn(
                    "flex h-12 items-center rounded-md border px-3 text-sm font-medium",
                    isActive(i.href)
                      ? "border-primary bg-primary text-primary-foreground"
                      : "hover:bg-accent",
                  )}
                >
                  {i.label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between gap-2 border-t pt-3">
            <Link
              href="/cuenta"
              onClick={() => setMoreOpen(false)}
              className="flex min-h-11 items-center gap-2 text-sm font-medium hover:underline"
            >
              <UserRound className="size-4" aria-hidden /> {userName}
            </Link>
            <form action={logoutAction}>
              <Button type="submit" variant="outline" size="sm">
                <LogOut /> Salir
              </Button>
            </form>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
