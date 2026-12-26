"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { clubNow, minToHHmm, slotLabel } from "@/domain/time";
import {
  BOOKING_TYPE_LABELS,
  PAYMENT_METHOD_SHORT,
  bookingTypeLabel,
  type BookingType,
  type PaymentMethod,
  type Role,
} from "@/domain/types";
import {
  GHOST_COLOR,
  TOURNAMENT_PRESETS,
  TYPE_COLORS,
  blockColor,
  readableText,
} from "@/lib/colors";
import { amountLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { tournamentPlayers } from "@/lib/tournament-players";
import type { BookingView } from "@/server/bookings";
import { canSwapCourtsAction, moveBookingAction, swapCourtsAction } from "@/app/(app)/actions";
import { ConfirmDialog } from "./confirm-dialog";
import { LightsButton } from "./lights-button";
import { BookingDetailDialog } from "./booking-detail-dialog";
import {
  NewBookingDialog,
  type CoachOpt,
  type CourtOpt,
  type NewSlot,
  type TrainingPlanOpt,
} from "./new-booking-dialog";

const ROW_H = 44;
const TIME_COL = 84;
/** Ancho mínimo por cancha: 84 + 4 × 140 = 644 px, entra en una tablet de 820 px. */
const COURT_MIN = 140;

/** Texto principal del bloque: clases = profesor (+ alumno); torneos = nombre + etiqueta. */
export function viewLabel(b: BookingView): string {
  const type = b.type as BookingType;
  if (type === "ANULADA") return b.label ?? "Anulada";
  if (b.tournamentName)
    return [b.tournamentName, b.label, tournamentPlayers(b)].filter(Boolean).join(" · ");
  if (type === "CLASE_GRUPAL")
    return `${b.groupName ?? "CLASE GRUPAL"} (${b.participantCount}/${b.capacity ?? "?"})`;
  if (type === "CLASE_PARTICULAR")
    return [b.coachName, b.label].filter(Boolean).join(" · ") || "Clase";
  // Interparque no lleva cliente: el bloque se nombra por sus jugadores.
  if (type === "INTERPARQUE")
    return b.participants.length
      ? b.participants.map((p) => p.name).join(" vs ")
      : (b.clientName ?? b.label ?? "Interparque");
  return b.clientName ?? b.label ?? b.coachName ?? `⚠ Sin cliente · ${BOOKING_TYPE_LABELS[type]}`;
}

export function DayGrid({
  date,
  courts,
  bookings,
  coaches,
  openMin,
  closeMin,
  closed,
  lightsOnMin = null,
  role,
  waTemplates,
  defaultMonthlyPrice,
  trainingPlans,
}: {
  date: string;
  courts: CourtOpt[];
  /** Incluye CANCELADO/LIBERADO: se dibujan en gris, sin bloquear el horario. */
  bookings: BookingView[];
  coaches: CoachOpt[];
  openMin: number;
  closeMin: number;
  closed: boolean;
  /** Hora en que se prendió la luz ese día (null: no se cargó). */
  lightsOnMin?: number | null;
  role: Role;
  waTemplates?: Record<string, string>;
  defaultMonthlyPrice?: number;
  trainingPlans?: TrainingPlanOpt[];
}) {
  const [slot, setSlot] = useState<NewSlot | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const router = useRouter();
  const [showGhosts, setShowGhosts] = useState(false);
  // Arrastrar sobre otra cancha ocupada: si se pueden intercambiar, se pregunta.
  const [swapAsk, setSwapAsk] = useState<{ a: BookingView; b: BookingView } | null>(null);
  const [swapping, setSwapping] = useState(false);
  const active = bookings.filter((b) => b.status === "CONFIRMADO");
  // Arrastre con el mouse: cambia de cancha y/o de horario (de a 30') conservando la duración.
  const gridRef = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const press = useRef<{
    b: BookingView;
    x: number;
    y: number;
    offsetRows: number;
    touch: boolean;
    active: boolean;
  } | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragActive = useRef(false);

  // En celular el arrastre empieza con una pulsación larga; mientras dura no se debe scrollear.
  useEffect(() => {
    const block = (e: TouchEvent) => {
      if (dragActive.current && e.cancelable) e.preventDefault();
    };
    document.addEventListener("touchmove", block, { passive: false });
    return () => document.removeEventListener("touchmove", block);
  }, []);

  function stopHold() {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  }
  function finishPress() {
    stopHold();
    press.current = null;
    dragActive.current = false;
    document.body.style.cursor = "";
  }
  const [drag, setDrag] = useState<{
    id: string;
    moved: boolean;
    ci: number;
    startMin: number;
  } | null>(null);

  function targetOf(e: { clientX: number; clientY: number }, b: BookingView, offsetRows: number) {
    const g = gridRef.current!.getBoundingClientRect();
    const colW = (g.width - TIME_COL) / courts.length;
    const ci = Math.min(
      courts.length - 1,
      Math.max(0, Math.floor((e.clientX - g.left - TIME_COL) / colW)),
    );
    const dur = b.endMin - b.startMin;
    const row = Math.floor((e.clientY - g.top - 40) / ROW_H) - offsetRows;
    const startMin = Math.min(closeMin - dur, Math.max(openMin, openMin + row * 30));
    return { ci, startMin };
  }

  function startPress(e: React.PointerEvent<HTMLButtonElement>, b: BookingView) {
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const touch = e.pointerType === "touch";
    const p = {
      b,
      x: e.clientX,
      y: e.clientY,
      offsetRows: Math.max(0, Math.floor((e.clientY - r.top) / ROW_H)),
      touch,
      active: !touch,
    };
    press.current = p;
    const el = e.currentTarget;
    const pointerId = e.pointerId;
    if (touch) {
      holdTimer.current = setTimeout(() => {
        if (press.current !== p) return;
        p.active = true;
        dragActive.current = true;
        navigator.vibrate?.(30);
        try {
          el.setPointerCapture(pointerId);
        } catch {}
        setDrag({
          id: b.id,
          moved: true,
          ci: courtIndex.get(b.courtId) ?? 0,
          startMin: b.startMin,
        });
      }, 400);
    } else el.setPointerCapture(pointerId);
  }

  function movePress(e: React.PointerEvent) {
    const p = press.current;
    if (!p) return;
    const far = Math.hypot(e.clientX - p.x, e.clientY - p.y) > (p.touch ? 10 : 6);
    if (p.touch && !p.active) {
      if (far) finishPress(); // el dedo se movió antes de la pulsación larga: era un scroll
      return;
    }
    if (!drag?.moved && !far) return;
    document.body.style.cursor = "grabbing";
    setDrag({ id: p.b.id, moved: true, ...targetOf(e, p.b, p.offsetRows) });
  }

  async function endPress(e: React.PointerEvent) {
    const p = press.current;
    finishPress();
    if (!p || !p.active || !drag?.moved) return setDrag(null);
    suppressClick.current = true;
    setTimeout(() => (suppressClick.current = false), 60);
    const t = targetOf(e, p.b, p.offsetRows);
    setDrag(null);
    const courtId = courts[t.ci].id;
    if (courtId === p.b.courtId && t.startMin === p.b.startMin) return;
    const end = t.startMin + (p.b.endMin - p.b.startMin);
    const taken = active.filter(
      (x) => x.id !== p.b.id && x.courtId === courtId && x.startMin < end && x.endMin > t.startMin,
    );
    if (taken.length === 1 && courtId !== p.b.courtId) {
      const can = await canSwapCourtsAction(p.b.id, taken[0].id);
      if (can.ok && can.data.possible) {
        setSwapAsk({ a: p.b, b: taken[0] });
        return;
      }
    }
    const r = await moveBookingAction(p.b.id, {
      courtId,
      startMin: t.startMin,
      endMin: t.startMin + (p.b.endMin - p.b.startMin),
    });
    if (r.ok) {
      toast.success("Turno movido.");
      router.refresh();
    } else toast.error(r.error);
  }

  const courtName = (id: string) => courts.find((c) => c.id === id)?.name ?? "";
  const ghosts = bookings.filter((b) => b.status !== "CONFIRMADO");
  const selected = active.find((b) => b.id === selectedId) ?? null;

  if (closed) {
    return (
      <p className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
        El club está cerrado este día.
      </p>
    );
  }

  const rows = Math.max(0, (closeMin - openMin) / 30);
  const courtIndex = new Map(courts.map((c, i) => [c.id, i]));
  const covered = new Set<string>();
  for (const b of active) {
    for (let m = b.startMin; m < b.endMin; m += 30) covered.add(`${b.courtId}:${m}`);
  }

  /** Primera cancha libre desde la próxima media hora (hoy) o desde la apertura (otros días). */
  function openNewBooking() {
    const now = clubNow();
    let from = openMin;
    if (date === now.date) from = Math.max(openMin, Math.floor(now.minutes / 30) * 30 + 30);
    for (let m = from; m + 30 <= closeMin; m += 30) {
      const free = courts.find((c) => !covered.has(`${c.id}:${m}`));
      if (free) return setSlot({ courtId: free.id, startMin: m });
    }
    toast.error("No quedan huecos libres este día.");
  }

  return (
    <>
      <ConfirmDialog
        open={!!swapAsk}
        title="¿Intercambiar canchas?"
        message={
          swapAsk
            ? `${viewLabel(swapAsk.a)} (${courtName(swapAsk.a.courtId)}, ${minToHHmm(swapAsk.a.startMin)}) pasa a ${courtName(swapAsk.b.courtId)} y ${viewLabel(swapAsk.b)} (${minToHHmm(swapAsk.b.startMin)}) pasa a ${courtName(swapAsk.a.courtId)}.`
            : ""
        }
        yesLabel="Sí"
        noLabel="No"
        pending={swapping}
        onNo={() => setSwapAsk(null)}
        onYes={async () => {
          if (!swapAsk) return;
          setSwapping(true);
          const r = await swapCourtsAction(swapAsk.a.id, swapAsk.b.id);
          setSwapping(false);
          setSwapAsk(null);
          if (r.ok) {
            toast.success("Canchas intercambiadas.");
            router.refresh();
          } else toast.error(r.error);
        }}
      />
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <Button type="button" onClick={openNewBooking} disabled={courts.length === 0}>
          <Plus /> Nuevo turno
        </Button>
        <LightsButton date={date} openMin={openMin} closeMin={closeMin} lightsOnMin={lightsOnMin} />
        <Legend />
        {ghosts.length > 0 && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="size-4"
              checked={showGhosts}
              onChange={(e) => setShowGhosts(e.target.checked)}
            />
            Mostrar cancelados ({ghosts.length})
          </label>
        )}
      </div>
      <div
        className="relative max-h-[calc(100dvh-13rem)] overflow-auto rounded-lg border bg-card"
        data-testid="day-grid"
      >
        <div
          ref={gridRef}
          className="grid w-full"
          style={{
            // Columnas de ancho fijo repartido: el texto largo se corta (truncate), no agranda la grilla.
            minWidth: TIME_COL + courts.length * COURT_MIN,
            gridTemplateColumns: `${TIME_COL}px repeat(${courts.length}, minmax(0, 1fr))`,
            gridTemplateRows: `40px repeat(${rows}, ${ROW_H}px)`,
          }}
        >
          <div className="sticky left-0 top-0 z-20 border-b border-r bg-card" />
          {courts.map((c, i) => (
            <div
              key={c.id}
              className="sticky top-0 z-10 flex items-center justify-center border-b border-r bg-card text-sm font-semibold"
              style={{ gridColumn: i + 2, gridRow: 1 }}
            >
              {c.name}
            </div>
          ))}

          {Array.from({ length: rows }, (_, r) => {
            const m = openMin + r * 30;
            return (
              <div
                key={`t${m}`}
                className={cn(
                  "sticky left-0 z-10 border-r bg-card px-1 pt-0.5 text-right text-xs",
                  m % 60 === 0
                    ? "border-t font-semibold"
                    : "border-t border-dashed text-muted-foreground",
                )}
                style={{ gridColumn: 1, gridRow: r + 2 }}
              >
                {lightsOnMin === m && (
                  <span role="img" aria-label="Se prendió la luz" title="Se prendió la luz">
                    💡{" "}
                  </span>
                )}
                {slotLabel(m)}
              </div>
            );
          })}

          {courts.flatMap((c, ci) =>
            Array.from({ length: rows }, (_, r) => {
              const m = openMin + r * 30;
              if (covered.has(`${c.id}:${m}`)) return null;
              return (
                <button
                  key={`${c.id}-${m}`}
                  type="button"
                  aria-label={`Libre ${c.name} ${minToHHmm(m)}`}
                  data-testid={`free-${ci}-${m}`}
                  onClick={() => setSlot({ courtId: c.id, startMin: m })}
                  className={cn(
                    "border-r border-r-[#e8dfcc] bg-[#fbf7ee] text-muted-foreground/40 transition-colors hover:bg-accent hover:text-primary",
                    m % 60 === 0
                      ? "border-t border-t-[#e8dfcc]"
                      : "border-t border-dashed border-t-[#efe7d6]",
                  )}
                  style={{ gridColumn: ci + 2, gridRow: r + 2 }}
                >
                  +
                </button>
              );
            }),
          )}

          {/* Cancelados / "no vino" / fechas liberadas: fantasmas grises que no bloquean los clics */}
          {showGhosts &&
            ghosts.map((b) => {
              const ci = courtIndex.get(b.courtId);
              if (ci === undefined) return null;
              const r = (b.startMin - openMin) / 30;
              const span = (b.endMin - b.startMin) / 30;
              return (
                <div
                  key={b.id}
                  data-testid={`ghost-${b.id}`}
                  aria-hidden
                  className="pointer-events-none z-[2] m-px flex flex-col overflow-hidden rounded-md px-2 py-1 text-xs line-through opacity-80"
                  style={{
                    gridColumn: ci + 2,
                    gridRow: `${r + 2} / span ${span}`,
                    background: GHOST_COLOR,
                    color: readableText(GHOST_COLOR),
                  }}
                >
                  <span className="truncate font-semibold">{viewLabel(b)}</span>
                  <span>{b.status === "LIBERADO" ? "liberado" : "cancelado"}</span>
                </div>
              );
            })}

          {drag?.moved &&
            (() => {
              const b = active.find((x) => x.id === drag.id);
              if (!b) return null;
              const span = (b.endMin - b.startMin) / 30;
              return (
                <div
                  aria-hidden
                  className="pointer-events-none z-[8] m-px flex items-start rounded-md border-2 border-dashed border-primary bg-primary/20 px-2 py-1 text-xs font-semibold text-primary"
                  style={{
                    gridColumn: drag.ci + 2,
                    gridRow: `${(drag.startMin - openMin) / 30 + 2} / span ${span}`,
                  }}
                >
                  {minToHHmm(drag.startMin)}–{minToHHmm(drag.startMin + b.endMin - b.startMin)}
                </div>
              );
            })()}

          {active.map((b) => {
            const ci = courtIndex.get(b.courtId);
            if (ci === undefined) return null;
            const r = (b.startMin - openMin) / 30;
            const span = (b.endMin - b.startMin) / 30;
            const bg = blockColor(b.type, b.tournamentColor);
            const amount = amountLabel(b);
            const typeText = bookingTypeLabel(b.type, b.tournamentFormat, b.tournamentMaster);
            // Clase grupal: el título dice «CLASE GRUPAL» y junto al horario va el profesor asignado.
            const when = `${minToHHmm(b.startMin)}–${minToHHmm(b.endMin)} · ${
              b.type === "CLASE_GRUPAL" ? (b.coachName ?? "Sin profesor") : typeText
            }`;
            const mensual = !!b.tournamentName && b.tournamentFormat === "MENSUAL";
            const players = tournamentPlayers(b);
            const owing = b.playersOwing ?? [];
            const status =
              b.paymentStatus === "PAGADO"
                ? "Pagado"
                : b.paymentStatus === "SENA"
                  ? "Seña"
                  : "Pendiente";
            return (
              <button
                key={b.id}
                type="button"
                data-testid={`booking-${b.id}`}
                onPointerDown={(e) => startPress(e, b)}
                onPointerMove={movePress}
                onPointerUp={endPress}
                onPointerCancel={() => {
                  finishPress();
                  setDrag(null);
                }}
                onContextMenu={(e) => e.preventDefault()}
                title={[viewLabel(b), when, amount && `${amount} (${status})`]
                  .filter(Boolean)
                  .join("\n")}
                onClick={() => {
                  if (suppressClick.current) {
                    suppressClick.current = false;
                    return;
                  }
                  setSelectedId(b.id);
                }}
                className={cn(
                  "z-[5] m-px flex min-w-0 cursor-grab select-none flex-col items-start gap-0.5 rounded-md border border-black/25 px-2 py-1 text-left text-xs shadow-sm transition-[opacity,transform] hover:brightness-95",
                  // Partidos de torneo: si los datos no entran en el cuadrado, el bloque se estira hacia
                  // abajo (nunca se cortan); el resto de los bloques recorta el texto largo.
                  // Torneo mensual: el bloque mide exactamente el alto del turno y recorta lo que no entra.
                  b.tournamentName && !mensual ? "z-[6] overflow-visible" : "overflow-hidden",
                  drag?.moved && drag.id === b.id && "scale-90 opacity-40",
                )}
                style={{
                  gridColumn: ci + 2,
                  gridRow: `${r + 2} / span ${span}`,
                  background: bg,
                  color: readableText(bg),
                  ...(b.tournamentName && !mensual
                    ? { alignSelf: "start", minHeight: span * ROW_H - 2 }
                    : {}),
                }}
              >
                {mensual ? (
                  // Torneo mensual (y Master): alto fijo del turno. Línea 1 hora · categoría, luego jugadores
                  // (hasta 2 líneas), resultado, y el chip de inscripción abajo. El nombre del torneo y el
                  // horario completo están en el title del bloque.
                  <>
                    <span
                      data-testid={`tournament-text-${b.id}`}
                      className="flex w-full min-w-0 flex-col items-start gap-0.5"
                    >
                      <span className="w-full min-w-0 truncate text-xs font-semibold leading-tight">
                        {minToHHmm(b.startMin)} · {b.label ?? b.tournamentName}
                      </span>
                      {span > 1 && players && (
                        <span className="line-clamp-2 w-full min-w-0 whitespace-normal break-words text-xs font-normal leading-tight">
                          {players}
                        </span>
                      )}
                      {span > 1 &&
                        (b.result ? (
                          <span
                            className="w-full min-w-0 truncate text-xs font-semibold leading-tight"
                            data-testid={`tournament-result-${b.id}`}
                          >
                            Resultado: {b.result}
                          </span>
                        ) : (
                          <span
                            className="w-full min-w-0 truncate text-xs font-normal italic leading-tight"
                            data-testid={`tournament-noresult-${b.id}`}
                          >
                            + Cargar resultado
                          </span>
                        ))}
                    </span>
                    {b.playersOwed !== null && b.playersOwed !== undefined && (
                      <span
                        data-testid={`owed-${b.id}`}
                        title={
                          b.playersOwed > 0
                            ? `Debe inscripción: ${owing
                                .map((d) => (d.count > 1 ? `${d.name} (${d.count})` : d.name))
                                .join(", ")}`
                            : "Inscripción al día"
                        }
                        className={cn(
                          "mt-auto block w-fit min-w-0 max-w-full truncate rounded-full px-1.5 text-xs font-semibold leading-4",
                          b.playersOwed > 0
                            ? "bg-red-100 text-red-900"
                            : "bg-green-100 text-green-900",
                        )}
                      >
                        {b.playersOwed > 0
                          ? `Debe: ${owing
                              .map((d) => {
                                const surname = d.name.trim().split(/\s+/).at(-1) ?? d.name;
                                return d.count > 1 ? `${surname} (${d.count})` : surname;
                              })
                              .join(", ")}`
                          : "Inscripción al día"}
                      </span>
                    )}
                  </>
                ) : b.tournamentName ? (
                  // Partido de torneo: torneo, categoría y jugadores se ven siempre, sea cual sea el
                  // alto del bloque (el texto se ajusta en varias líneas y achica la letra si es corto).
                  <span
                    data-testid={`tournament-text-${b.id}`}
                    className={cn(
                      "w-full min-w-0 whitespace-normal break-words font-semibold",
                      span <= 1 ? "text-xs leading-[1.1]" : "text-xs leading-tight",
                    )}
                  >
                    {span <= 1 && <span className="font-normal">{when.split(" · ")[0]} · </span>}
                    {b.tournamentName}
                    {b.label ? ` · ${b.label}` : ""}
                    {b.tournamentLiga && b.teamName && b.awayTeamName ? (
                      // Liga: se juega toda en el club; los dos capitanes son los clientes.
                      <span className="block font-normal" data-testid={`team-${b.id}`}>
                        {b.teamName} vs {b.awayTeamName}
                        {b.clientName && b.awayCaptainName
                          ? ` (cap. ${b.clientName} y ${b.awayCaptainName})`
                          : ""}
                      </span>
                    ) : b.tournamentFormat === "EQUIPOS" && b.teamName ? (
                      <span className="block font-normal" data-testid={`team-${b.id}`}>
                        {b.teamName}
                        {b.clientName ? ` (cap. ${b.clientName})` : ""}
                        {b.players ? ` vs ${b.players}` : ""}
                      </span>
                    ) : tournamentPlayers(b) ? (
                      <span className="block font-normal">{tournamentPlayers(b)}</span>
                    ) : null}
                    {b.tournamentFormat === "MENSUAL" ? (
                      // Resultado del partido: línea propia debajo; sin cargar, una pista para cargarlo.
                      b.result ? (
                        <span
                          className="block font-semibold"
                          data-testid={`tournament-result-${b.id}`}
                        >
                          Resultado: {b.result}
                        </span>
                      ) : (
                        <span
                          className="block font-normal italic"
                          data-testid={`tournament-noresult-${b.id}`}
                        >
                          + Cargar resultado
                        </span>
                      )
                    ) : b.notes ? (
                      <span className="block font-normal" data-testid={`tournament-notes-${b.id}`}>
                        {b.notes}
                      </span>
                    ) : null}
                    {span > 1 && <span className="block font-normal">{when}</span>}
                  </span>
                ) : (
                  <>
                    <span className="w-full min-w-0 truncate text-sm font-semibold">
                      {viewLabel(b)}
                    </span>
                    <span className="w-full min-w-0 truncate">{when}</span>
                    {b.type === "INTERPARQUE" && (
                      // Interparque: el resultado (o la pista para cargarlo), a la vista en la planilla.
                      <span
                        className="w-full min-w-0 whitespace-normal break-words leading-tight"
                        data-testid={`interparque-${b.id}`}
                      >
                        {/* Los jugadores ya son el título del bloque (viewLabel). */}
                        {b.result ? (
                          <span className="block font-semibold">Resultado: {b.result}</span>
                        ) : (
                          <span className="block italic">+ Cargar resultado</span>
                        )}
                      </span>
                    )}
                  </>
                )}
                {!mensual && b.playersOwed !== null && b.playersOwed !== undefined && (
                  <span
                    data-testid={`owed-${b.id}`}
                    className="mt-auto w-fit rounded-full bg-white/80 px-1.5 text-xs font-semibold leading-4 text-black"
                  >
                    {b.playersOwed > 0
                      ? `Debe inscripción: ${b.playersOwing
                          .map((d) => (d.count > 1 ? `${d.name} (${d.count})` : d.name))
                          .join(", ")}`
                      : "Inscripción al día"}
                  </span>
                )}
                {amount && (
                  <span
                    className={cn(
                      "mt-auto flex w-full min-w-0 items-center gap-x-1.5 font-semibold",
                      // Bloque de media hora: una sola línea; lo que no entra se corta con «…».
                      span <= 1 ? "flex-nowrap overflow-hidden" : "flex-wrap",
                    )}
                    data-testid={`pay-${b.id}`}
                  >
                    <span className={span <= 1 ? "min-w-0 truncate" : "whitespace-nowrap"}>
                      {amount}
                    </span>
                    {b.paidMethods.map((m) => (
                      <span
                        key={m}
                        className="shrink-0 rounded bg-black/20 px-1 text-xs leading-4"
                        title={m}
                      >
                        {PAYMENT_METHOD_SHORT[m as PaymentMethod] ?? m}
                      </span>
                    ))}
                    <span className="ml-auto shrink-0 rounded-full bg-white/70 px-1.5 text-xs leading-4 text-black">
                      {status}
                    </span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <NewBookingDialog
        slot={slot}
        date={date}
        courts={courts}
        coaches={coaches}
        openMin={openMin}
        closeMin={closeMin}
        role={role}
        defaultMonthlyPrice={defaultMonthlyPrice}
        trainingPlans={trainingPlans}
        onClose={() => setSlot(null)}
      />
      <BookingDetailDialog
        courts={courts}
        openMin={openMin}
        closeMin={closeMin}
        booking={selected}
        role={role}
        waTemplates={waTemplates}
        onClose={() => setSelectedId(null)}
      />
    </>
  );
}

export function Legend() {
  // El torneo mensual se lista con su color propio (TOURNAMENT_PRESETS): no repetirlo como tipo.
  const types = (Object.keys(TYPE_COLORS) as BookingType[]).filter(
    (t) => t !== "TORNEO_SINGLE_DOBLE",
  );
  return (
    <ul
      className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
      aria-label="Leyenda"
    >
      {types.map((t) => (
        <li key={t} className="flex items-center gap-1.5">
          <span
            className="size-3 rounded-sm border border-black/20"
            style={{ background: TYPE_COLORS[t] }}
          />
          {BOOKING_TYPE_LABELS[t]}
        </li>
      ))}
      {TOURNAMENT_PRESETS.map((p) => (
        <li key={p.name} className="flex items-center gap-1.5">
          <span
            className="size-3 rounded-sm border border-black/20"
            style={{ background: p.color }}
          />
          {p.name}
        </li>
      ))}
      <li className="flex items-center gap-1.5">
        <span
          className="size-3 rounded-sm border border-black/20"
          style={{ background: GHOST_COLOR }}
        />
        Cancelado / no vino
      </li>
    </ul>
  );
}
