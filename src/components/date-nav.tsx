"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { addDays, formatDateLong } from "@/domain/time";

/** Navegación por día: ← día →, «Ir a hoy» (o «Hoy» en verde si ya estás en hoy) y selector de fecha. `base` es la ruta (ej. "/"). */
export function DateNav({
  date,
  today,
  base = "/",
  step = 1,
  label,
}: {
  date: string;
  today: string;
  base?: string;
  step?: number;
  label?: string;
}) {
  const router = useRouter();
  const href = (d: string) => `${base}?fecha=${d}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button asChild variant="outline" size="icon" aria-label="Día anterior">
        <Link href={href(addDays(date, -step))}>
          <ChevronLeft />
        </Link>
      </Button>
      <Button asChild variant="outline" size="icon" aria-label="Día siguiente">
        <Link href={href(addDays(date, step))}>
          <ChevronRight />
        </Link>
      </Button>
      {date === today ? (
        <Button asChild className="bg-green-700 text-white hover:bg-green-800">
          <Link href={href(today)} aria-current="date">
            Hoy
          </Link>
        </Button>
      ) : (
        <Button asChild variant="outline">
          <Link href={href(today)}>Ir a hoy</Link>
        </Button>
      )}
      <input
        type="date"
        aria-label="Elegir fecha"
        value={date}
        onChange={(e) => e.target.value && router.push(href(e.target.value))}
        className="h-10 rounded-md border border-input bg-card px-2 text-sm"
      />
      <h1 className="text-lg font-bold sm:text-xl">{label ?? formatDateLong(date)}</h1>
    </div>
  );
}
