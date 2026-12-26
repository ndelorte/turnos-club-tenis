import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SERIES_TYPES, BOOKING_TYPE_LABELS, type BookingType } from "@/domain/types";
import { WEEKDAY_NAMES, formatDateShort, minToHHmm } from "@/domain/time";
import { formatARS } from "@/lib/format";
import { TYPE_COLORS } from "@/lib/colors";
import { db } from "@/server/db";
import { listSeries } from "@/server/recurring";
import { requirePageRole } from "@/server/session";

export const metadata = { title: "Fijos · Organizador de Turnos" };

export default async function FijosPage({
  searchParams,
}: {
  searchParams: Promise<{ estado?: string; tipo?: string; cancha?: string; dia?: string }>;
}) {
  const user = await requirePageRole("ADMIN", "RECEPCION");
  const sp = await searchParams;
  const estado = sp.estado === "FINALIZADAS" || sp.estado === "TODAS" ? sp.estado : "ACTIVAS";
  const [series, courts] = await Promise.all([
    listSeries(user, {
      status: estado,
      type: sp.tipo || undefined,
      courtId: sp.cancha || undefined,
      weekday: sp.dia !== undefined && sp.dia !== "" ? Number(sp.dia) : undefined,
    }),
    db.court.findMany({ orderBy: { number: "asc" } }),
  ]);

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-bold">Fijos y series</h1>
        <p className="text-sm text-muted-foreground">
          Turnos semanales recurrentes. Para crear uno, abrí un horario libre en la grilla y marcá
          “Repetir semanalmente”.
        </p>
      </div>

      <form className="grid grid-cols-2 gap-2 sm:grid-cols-5" method="get">
        <Select name="estado" defaultValue={estado} aria-label="Estado">
          <option value="ACTIVAS">Activas</option>
          <option value="FINALIZADAS">Finalizadas</option>
          <option value="TODAS">Todas</option>
        </Select>
        <Select name="tipo" defaultValue={sp.tipo ?? ""} aria-label="Tipo">
          <option value="">Todos los tipos</option>
          {SERIES_TYPES.map((t) => (
            <option key={t} value={t}>
              {BOOKING_TYPE_LABELS[t]}
            </option>
          ))}
        </Select>
        <Select name="cancha" defaultValue={sp.cancha ?? ""} aria-label="Cancha">
          <option value="">Todas las canchas</option>
          {courts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select name="dia" defaultValue={sp.dia ?? ""} aria-label="Día">
          <option value="">Todos los días</option>
          {WEEKDAY_NAMES.map((n, i) => (
            <option key={n} value={i}>
              {n}
            </option>
          ))}
        </Select>
        <Button type="submit">Filtrar</Button>
      </form>

      {series.length === 0 ? (
        <p className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
          No hay series con esos filtros.
        </p>
      ) : (
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Día / hora</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Cancha</TableHead>
                <TableHead>Cliente / profesor</TableHead>
                <TableHead>Vigencia</TableHead>
                <TableHead>Precio</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {series.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="whitespace-nowrap font-medium">
                    {WEEKDAY_NAMES[s.weekday]} {minToHHmm(s.startMin)}–{minToHHmm(s.endMin)}
                  </TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="size-2.5 rounded-sm border border-black/20"
                        style={{ background: TYPE_COLORS[s.type as BookingType] }}
                      />
                      {BOOKING_TYPE_LABELS[s.type as BookingType]}
                    </span>
                  </TableCell>
                  <TableCell>{s.court.name}</TableCell>
                  <TableCell>
                    {[s.client?.name, s.coach?.name].filter(Boolean).join(" · ") || "—"}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatDateShort(s.validFrom)} →{" "}
                    {s.validUntil ? formatDateShort(s.validUntil) : "sin fin"}{" "}
                    {s.finished && <Badge variant="secondary">Finalizada</Badge>}
                  </TableCell>
                  <TableCell>{formatARS(s.price)}</TableCell>
                  <TableCell>
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/fijos/${s.id}`}>Ver</Link>
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
