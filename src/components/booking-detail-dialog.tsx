"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  durationOptions,
  formatDateLong,
  formatDateShort,
  formatDuration,
  minToHHmm,
  todayInClub,
} from "@/domain/time";
import { buildWhatsAppLink } from "@/domain/whatsapp";
import {
  bookingTypeLabel,
  PAYMENT_STATUS_LABELS,
  type BookingType,
  type Role,
} from "@/domain/types";
import { PAYMENT_BADGE } from "@/lib/constants";
import { blockColor } from "@/lib/colors";
import { formatARS } from "@/lib/format";
import type { BookingView } from "@/server/bookings";
import type { BookingEntry } from "@/server/tournaments";
import { ParticipantsPanel } from "./participants-panel";
import { PaymentForm } from "./payment-form";
import { PaymentsList } from "./payments-list";
import { WaiveEntryButton } from "./waive-entry-button";
import { otherDebtAction, updateBookingPriceAction } from "@/app/(app)/payments-actions";
import { editSeriesAction } from "@/app/(app)/fijos/actions";
import { parseARS } from "@/lib/format";
import {
  assignBookingClientAction,
  bookingEntriesAction,
  cancelBookingAction,
  moveBookingAction,
  setMatchResultAction,
  updateBookingTextAction,
  setMatchPlayersAction,
  tournamentPlayersAction,
  changeMatchTournamentAction,
  tournamentNamesAction,
} from "@/app/(app)/actions";
import { Select } from "@/components/ui/select";
import { ClientPicker, type PickedClient } from "./client-picker";
import { MatchPlayersFields, type PlayerOpt } from "./player-picker";
import { matchPlayersText } from "@/domain/names";
import { endSeriesAction, releaseDateAction } from "@/app/(app)/fijos/actions";

export function BookingDetailDialog({
  courts,
  openMin,
  closeMin,
  booking,
  role,
  waTemplates,
  onClose,
}: {
  /** Para poder mover el turno (sólo desde la planilla del día). */
  courts?: { id: string; name: string }[];
  openMin?: number;
  closeMin?: number;
  booking: BookingView | null;
  role: Role;
  waTemplates?: Record<string, string>;
  onClose: () => void;
}) {
  return (
    <Dialog open={!!booking} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        {booking && (
          <Detail
            key={booking.id}
            booking={booking}
            courts={courts}
            openMin={openMin}
            closeMin={closeMin}
            role={role}
            waTemplates={waTemplates}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b py-1.5 text-sm last:border-0">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  );
}

function Detail({
  booking: b,
  courts,
  openMin,
  closeMin,
  role,
  waTemplates,
  onClose,
}: {
  courts?: { id: string; name: string }[];
  openMin?: number;
  closeMin?: number;
  booking: BookingView;
  role: Role;
  waTemplates?: Record<string, string>;
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // Cancelar: null = cerrado; CHOOSE = turno fijo (¿sólo hoy o de hoy en adelante?); PAYMENTS = el
  // turno tiene pagos y hay que decidir qué pasa con ellos.
  const [cancelStep, setCancelStep] = useState<null | "CHOOSE" | "PAYMENTS">(null);
  const cancelling = cancelStep !== null;
  const [reason, setReason] = useState("");
  const [voidPayments, setVoidPayments] = useState(false);
  const type = b.type as BookingType;

  /** Una sola fecha: si no tiene pagos se cancela de una; si tiene, se pregunta qué hacer con ellos. */
  function cancelOne() {
    if (b.paid > 0) setCancelStep("PAYMENTS");
    else doCancel();
  }

  /** Turno fijo: baja de la serie desde este día (o desde hoy si el turno ya pasó). */
  function cancelFromHere() {
    if (!b.seriesId) return;
    const today = todayInClub();
    const from = b.date > today ? b.date : today;
    const seriesId = b.seriesId;
    start(async () => {
      const r = await endSeriesAction({ seriesId, effectiveFrom: from });
      if (!r.ok) return void toast.error(r.error);
      const kept = r.data.keptPaid;
      toast.success(
        kept.length
          ? `Turno fijo cancelado desde el ${formatDateShort(from)}. Quedan las fechas con pagos: ${kept.map(formatDateShort).join(", ")}.`
          : `Turno fijo cancelado desde el ${formatDateShort(from)}.`,
      );
      router.refresh();
      onClose();
    });
  }

  function doCancel() {
    start(async () => {
      const r = await cancelBookingAction({ id: b.id, reason, voidPayments });
      if (r.ok) {
        toast.success("Turno cancelado.");
        router.refresh();
        onClose();
      } else toast.error(r.error);
    });
  }

  const vars = {
    cliente: b.clientName ?? "",
    fecha: formatDateLong(b.date),
    hora: minToHHmm(b.startMin),
    cancha: b.courtName,
    tipo: bookingTypeLabel(type, b.tournamentFormat, b.tournamentMaster),
    precio: formatARS(b.price),
  };
  const waLinks = (
    [
      ["WhatsApp: confirmar", waTemplates?.wa_confirmacion],
      ["WhatsApp: recordar", waTemplates?.wa_recordatorio],
    ] as const
  ).flatMap(([label, tpl]) => {
    const href = tpl ? buildWhatsAppLink(b.clientPhone, tpl, vars) : null;
    return href ? [{ label, href }] : [];
  });

  function doRelease() {
    if (!window.confirm("¿Liberar esta fecha? La cancha queda libre y la serie sigue.")) return;
    start(async () => {
      const r = await releaseDateAction(b.id);
      if (r.ok) {
        toast.success("Fecha liberada.");
        router.refresh();
        onClose();
      } else toast.error(r.error);
    });
  }

  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <span
            className="size-3 rounded-sm border border-black/20"
            style={{ background: blockColor(type, b.tournamentColor) }}
          />
          {bookingTypeLabel(type, b.tournamentFormat, b.tournamentMaster)}
        </DialogTitle>
        <p className="text-sm text-muted-foreground">
          {formatDateLong(b.date)} · {minToHHmm(b.startMin)}–{minToHHmm(b.endMin)} · {b.courtName}
        </p>
      </DialogHeader>

      <dl>
        {b.clientName ? (
          b.tournamentLiga && b.awayCaptainName ? (
            <Row k="Clientes (capitanes)">
              {b.clientName} y {b.awayCaptainName}
            </Row>
          ) : (
            <Row k={type === "CLASE_PARTICULAR" ? "A cargo de" : "Cliente"}>{b.clientName}</Row>
          )
        ) : (
          type !== "CLASE_GRUPAL" &&
          type !== "INTERPARQUE" &&
          type !== "ANULADA" &&
          !b.tournamentName && (
            <div className="grid gap-2 rounded-md border border-amber-300 bg-amber-50 p-2">
              <p className="text-sm font-medium text-amber-800">⚠ Sin cliente asignado</p>
              <ClientPicker
                id="bd-client"
                label="Asignar cliente"
                value={null}
                onChange={(c) => {
                  if (!c) return;
                  void assignBookingClientAction(b.id, c.id).then((r) => {
                    if (r.ok) {
                      toast.success("Cliente asignado.");
                      router.refresh();
                    } else toast.error(r.error);
                  });
                }}
              />
            </div>
          )
        )}
        {b.clientPhone && <Row k="Teléfono">{b.clientPhone}</Row>}
        {b.coachName && <Row k="Profesor">{b.coachName}</Row>}
        {b.tournamentName && <Row k="Torneo">{b.tournamentName}</Row>}
        {b.tournamentName && b.label && <Row k="Categoría">{b.label}</Row>}
        {b.tournamentLiga && b.teamName && b.awayTeamName ? (
          <Row k="Equipos">
            {b.teamName} vs {b.awayTeamName}
          </Row>
        ) : (
          b.tournamentName &&
          b.players && (
            <Row k={b.tournamentFormat === "EQUIPOS" ? "Club rival" : "Jugadores"}>{b.players}</Row>
          )
        )}
        {b.seriesId && <Row k="Serie">Turno fijo / recurrente</Row>}
        {type === "ANULADA" ? null : type === "CLASE_GRUPAL" && b.billing === "MENSUAL" ? (
          <Row k={`Cuota mensual por alumno (${b.period})`}>{formatARS(b.monthlyPrice ?? 0)}</Row>
        ) : (
          <Row
            k={
              type === "CLASE_GRUPAL"
                ? "Precio por alumno"
                : type === "INTERPARQUE"
                  ? "Precio por jugador"
                  : "Precio"
            }
          >
            {b.tournamentId === null ? (
              <PriceCell bookingId={b.id} price={b.price} />
            ) : (
              formatARS(b.price)
            )}
          </Row>
        )}
        {!b.tournamentName && b.label && (
          <Row
            k={
              type === "CLASE_PARTICULAR"
                ? "Alumno"
                : type === "ANULADA"
                  ? "Motivo"
                  : type === "DIA"
                    ? "Nombre temporal"
                    : "Etiqueta"
            }
          >
            {b.label}
          </Row>
        )}
        {b.tournamentId === null && type !== "ANULADA" && (
          <>
            <Row k="Pagado">{formatARS(b.paid)}</Row>
            <Row k="Estado">
              <Badge variant={PAYMENT_BADGE[b.paymentStatus]}>
                {PAYMENT_STATUS_LABELS[b.paymentStatus]}
              </Badge>
            </Row>
          </>
        )}
        {b.notes && type !== "ANULADA" && <Row k="Notas">{b.notes}</Row>}
      </dl>

      {(type === "CLASE_GRUPAL" || type === "INTERPARQUE") && <ParticipantsPanel booking={b} />}

      {(b.tournamentFormat === "MENSUAL" || b.type === "INTERPARQUE") && (
        <ResultEditor booking={b} />
      )}
      {b.tournamentFormat === "MENSUAL" && (role === "ADMIN" || role === "COORD_TORNEOS") && (
        <TournamentChanger booking={b} />
      )}
      {b.tournamentId !== null && <TextEditor booking={b} />}
      {b.tournamentId !== null && <TournamentCharges bookingId={b.id} role={role} />}

      {b.tournamentId === null && type !== "ANULADA" && (
        <section className="grid gap-3" aria-label="Cobros">
          <h3 className="font-semibold">Pagos</h3>
          <PaymentsList payments={b.payments} role={role} />
          {b.clientId && type !== "CLASE_GRUPAL" && type !== "INTERPARQUE" && (
            <ActiveDebt bookingId={b.id} version={`${b.paid}|${b.due}`} />
          )}
          {type === "CLASE_GRUPAL" || type === "INTERPARQUE" ? (
            b.participants
              .filter((p) => p.due - p.paid > 0)
              .map((p) =>
                b.billing === "MENSUAL" && b.seriesId ? (
                  <PaymentForm
                    key={p.id}
                    target={{ seriesId: b.seriesId, clientId: p.clientId, period: b.period }}
                    remaining={p.due - p.paid}
                    label={`Cobrar mes ${b.period} a ${p.name}`}
                  />
                ) : (
                  <PaymentForm
                    key={p.id}
                    target={{ participantId: p.id }}
                    remaining={p.due - p.paid}
                    label={`Cobrar a ${p.name}`}
                  />
                ),
              )
          ) : (
            <PaymentForm target={{ bookingId: b.id }} remaining={b.due - b.paid} paid={b.paid} />
          )}
        </section>
      )}

      {!cancelling &&
        b.clientName &&
        b.tournamentId === null &&
        !hasClassClient(type) &&
        type !== "ANULADA" && <ClientEditor booking={b} onDone={onClose} />}

      {!cancelling && courts && openMin !== undefined && closeMin !== undefined && (
        <MoveEditor
          booking={b}
          courts={courts}
          openMin={openMin}
          closeMin={closeMin}
          onDone={onClose}
        />
      )}

      {cancelStep === "CHOOSE" ? (
        <div className="grid gap-3 rounded-md border border-destructive/40 p-3">
          <p className="text-sm font-medium">Este turno es fijo. ¿Qué querés cancelar?</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" onClick={cancelOne} disabled={pending}>
              Solo por hoy
            </Button>
            <Button variant="destructive" onClick={cancelFromHere} disabled={pending}>
              De hoy en adelante
            </Button>
            <Button variant="ghost" onClick={() => setCancelStep(null)}>
              Volver
            </Button>
          </div>
        </div>
      ) : cancelStep === "PAYMENTS" ? (
        <div className="grid gap-3 rounded-md border border-destructive/40 p-3">
          <Label htmlFor="cancel-reason">Motivo (opcional)</Label>
          <Input id="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          {b.paid > 0 && (
            <div className="grid gap-2 text-sm">
              <p className="font-medium text-amber-800">
                Este turno tiene {formatARS(b.paid)} en pagos registrados.
              </p>
              {role === "ADMIN" ? (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={voidPayments}
                    onChange={(e) => setVoidPayments(e.target.checked)}
                  />
                  Anular también los pagos (si no, quedan como saldo a favor del cliente)
                </label>
              ) : (
                <p className="text-muted-foreground">
                  Los pagos quedan como saldo a favor del cliente. Un administrador puede anularlos.
                </p>
              )}
            </div>
          )}
          <div className="flex gap-2">
            <Button variant="destructive" onClick={doCancel} disabled={pending}>
              Confirmar cancelación
            </Button>
            <Button variant="ghost" onClick={() => setCancelStep(null)}>
              Volver
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {waLinks.map((l) => (
            <Button key={l.label} asChild variant="outline">
              <a href={l.href} target="_blank" rel="noreferrer">
                {l.label}
              </a>
            </Button>
          ))}
          {b.seriesId && (
            <>
              <Button variant="outline" onClick={doRelease} disabled={pending}>
                Liberar fecha
              </Button>
              <Button asChild variant="outline">
                <Link href={`/fijos/${b.seriesId}`}>Ver serie</Link>
              </Button>
            </>
          )}
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => (b.seriesId && !b.groupId ? setCancelStep("CHOOSE") : cancelOne())}
          >
            Cancelar
          </Button>
        </div>
      )}
    </div>
  );
}

/** Precio del turno con «Editar» al lado: cualquier rol lo cambia (queda en auditoría). */
function PriceCell({ bookingId, price }: { bookingId: string; price: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(price));

  if (!editing)
    return (
      <span className="inline-flex items-center gap-2">
        {formatARS(price)}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setValue(String(price));
            setEditing(true);
          }}
        >
          Editar
        </Button>
      </span>
    );
  return (
    <form
      className="inline-flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await updateBookingPriceAction(bookingId, parseARS(value) ?? 0);
          if (r.ok) {
            toast.success("Precio actualizado.");
            setEditing(false);
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      <Input
        aria-label="Nuevo precio"
        inputMode="numeric"
        autoFocus
        className="h-8 w-28 text-right"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <Button type="submit" size="sm" disabled={pending}>
        Guardar
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
        Cancelar
      </Button>
    </form>
  );
}

/** Pasar un partido de torneo mensual a otro torneo mensual (sólo ADMIN y la coordinadora). */
function TournamentChanger({ booking: b }: { booking: BookingView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [names, setNames] = useState<string[] | null>(null);
  const [name, setName] = useState(b.tournamentName ?? "");

  if (!open)
    return (
      <Button
        type="button"
        variant="outline"
        className="w-fit"
        onClick={() => {
          setOpen(true);
          void tournamentNamesAction("MENSUAL").then((r) => {
            if (r.ok) setNames(r.data);
            else toast.error(r.error);
          });
        }}
      >
        Cambiar torneo
      </Button>
    );
  return (
    <form
      className="grid gap-2 rounded-md border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await changeMatchTournamentAction(b.id, name);
          if (r.ok) {
            toast.success(`El partido pasó a «${r.data.name}».`);
            setOpen(false);
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      <Label htmlFor="blk-tournament">Torneo</Label>
      <Select
        id="blk-tournament"
        value={name}
        disabled={!names}
        onChange={(e) => setName(e.target.value)}
      >
        {(names ?? [name]).map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </Select>
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>
          Cancelar
        </Button>
        <Button type="submit" disabled={pending || !names || name === b.tournamentName}>
          Guardar
        </Button>
      </div>
    </form>
  );
}

/** Categoría, jugadores y notas de un bloque de torneo. */
function TextEditor({ booking: b }: { booking: BookingView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [label, setLabel] = useState(b.label ?? "");
  const [players, setPlayers] = useState(b.players ?? "");
  const [notes, setNotes] = useState(b.notes ?? "");
  const monthly = b.tournamentFormat === "MENSUAL";
  // Torneo mensual: jugadores inscriptos del partido (se puede reservar sin jugadores y completarlos).
  // Orden de los lugares: el de los nombres en el texto del partido (así se conservan las parejas).
  const text = (b.players ?? "").toLowerCase();
  const pos = (name: string) => {
    const i = text.indexOf(name.toLowerCase());
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const initialIds = [...b.participants]
    .sort((x, y) => pos(x.name) - pos(y.name))
    .map((p) => p.clientId);
  const [slots, setSlots] = useState(() => [0, 1, 2, 3].map((i) => initialIds[i] ?? ""));
  const [doubles, setDoubles] = useState(initialIds.length > 2);
  const [enrolled, setEnrolled] = useState<PlayerOpt[]>(
    b.participants.map((p) => ({ id: p.clientId, name: p.name })),
  );
  useEffect(() => {
    if (!monthly || !b.tournamentName) return;
    let cancelled = false;
    void tournamentPlayersAction(b.tournamentName).then((r) => {
      if (!cancelled && r.ok) setEnrolled(r.data);
    });
    return () => {
      cancelled = true;
    };
  }, [monthly, b.tournamentName]);
  const nameOf = (id: string) => enrolled.find((p) => p.id === id)?.name ?? "";
  const pickedIds = slots.filter((x, i, a) => x && a.indexOf(x) === i);
  const playersChanged = [...pickedIds].sort().join() !== [...initialIds].sort().join();
  // El texto «Jugadores» sigue a los elegidos mientras no se haya escrito otra cosa a mano.
  function onSlotsChange(next: string[]) {
    const prev = matchPlayersText(slots.map(nameOf), doubles);
    if (!players.trim() || players === prev)
      setPlayers(matchPlayersText(next.map(nameOf), doubles));
    setSlots(next);
  }
  return (
    <form
      className="grid gap-2 rounded-md border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          if (monthly && playersChanged) {
            const p = await setMatchPlayersAction(b.id, pickedIds);
            if (!p.ok) return void toast.error(p.error);
          }
          // En el torneo mensual no hay «notas»: el resultado se carga aparte.
          const r = await updateBookingTextAction(
            b.id,
            monthly ? { label, players } : { label, notes, players },
          );
          if (r.ok) {
            toast.success("Bloque actualizado.");
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      <Label htmlFor="blk-label">Categoría (ej. “damas +40A”, “final”)</Label>
      <Input
        id="blk-label"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        maxLength={80}
      />
      {monthly && (
        <div className="grid gap-2 rounded-md border p-2">
          <p className="text-sm font-medium">Jugadores del partido (inscriptos en el torneo)</p>
          {enrolled.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Este torneo todavía no tiene jugadores inscriptos: anotalos en Torneos &gt; detalle.
            </p>
          ) : (
            <MatchPlayersFields
              idPrefix="blk"
              players={enrolled}
              slots={slots}
              onSlotsChange={onSlotsChange}
              doubles={doubles}
              onDoublesChange={setDoubles}
            />
          )}
        </div>
      )}
      {/* Liga: no hay club rival (los dos equipos son del torneo). */}
      {!b.tournamentLiga && (
        <>
          <Label htmlFor="blk-players">
            {b.tournamentFormat === "EQUIPOS"
              ? "Club rival"
              : monthly
                ? "Jugadores (texto que se ve en la planilla)"
                : "Jugadores"}
          </Label>
          <Input
            id="blk-players"
            value={players}
            onChange={(e) => setPlayers(e.target.value)}
            maxLength={200}
          />
        </>
      )}
      {!monthly && (
        <>
          <Label htmlFor="blk-notes">Notas</Label>
          <Input
            id="blk-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={500}
          />
        </>
      )}
      <Button type="submit" variant="outline" disabled={pending} className="w-fit">
        Guardar
      </Button>
    </form>
  );
}

/** Aviso informativo: lo que el cliente debe además de este turno (no se cobra desde acá). */
function ActiveDebt({ bookingId, version }: { bookingId: string; version: string }) {
  const [info, setInfo] = useState<{ clientName: string; debt: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void otherDebtAction(bookingId).then((r) => {
      if (!cancelled && r.ok) setInfo(r.data);
    });
    return () => {
      cancelled = true;
    };
  }, [bookingId, version]);
  if (!info) return null;
  return (
    <p
      data-testid="active-debt"
      className={`flex items-center justify-between rounded-md border px-3 py-2 text-sm ${
        info.debt > 0 ? "border-destructive/50 bg-destructive/10 font-semibold" : "bg-muted/40"
      }`}
    >
      <span>Deuda activa (sin contar este turno)</span>
      <span>{formatARS(info.debt)}</span>
    </p>
  );
}

/** Resultado de un partido de torneo mensual: botón «Cargar resultado» y, cargado, se ve en la planilla. */
function ResultEditor({ booking: b }: { booking: BookingView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(b.result ?? "");
  if (!open)
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-md border p-3">
        <p className="text-sm">
          <span className="font-semibold">Resultado:</span>{" "}
          {b.result ?? <span className="text-muted-foreground">sin cargar</span>}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          {b.result ? "Editar resultado" : "Cargar resultado"}
        </Button>
      </div>
    );
  return (
    <form
      className="grid gap-2 rounded-md border p-3"
      aria-label="Resultado del partido"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await setMatchResultAction(b.id, value);
          if (r.ok) {
            toast.success(value.trim() ? "Resultado guardado." : "Resultado borrado.");
            setOpen(false);
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      <Label htmlFor="blk-result">Resultado</Label>
      <Input
        id="blk-result"
        autoFocus
        placeholder="Apellido Ganador 6/4 6/4"
        value={value}
        maxLength={80}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>
          Cancelar
        </Button>
        <Button type="submit" disabled={pending}>
          Guardar resultado
        </Button>
      </div>
    </form>
  );
}

/** Cobro de inscripciones / localía de un bloque de torneo, sin salir de la planilla del día. */
function TournamentCharges({ bookingId, role }: { bookingId: string; role: Role }) {
  const [entries, setEntries] = useState<BookingEntry[] | null>(null);
  const load = useCallback(async () => {
    const r = await bookingEntriesAction(bookingId);
    if (r.ok) setEntries(r.data);
  }, [bookingId]);
  useEffect(() => {
    void load();
  }, [load]);
  if (entries === null) return null;
  if (entries.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        No hay inscripciones para cobrar en este bloque.
      </p>
    );
  return (
    <section className="grid gap-3" aria-label="Cobros del torneo">
      <h3 className="font-semibold">Cobros del torneo</h3>
      {groupByPlayer(entries).map((group) =>
        group[0].kind === "INSCRIPCION" ? (
          <PlayerEntriesCard
            key={group[0].id}
            entries={group}
            role={role}
            onDone={() => void load()}
          />
        ) : (
          <SingleEntryCard
            key={group[0].id}
            entry={group[0]}
            role={role}
            onDone={() => void load()}
          />
        ),
      )}
    </section>
  );
}

/**
 * Inscripciones del mismo jugador juntas (mismo nombre, en el orden en que vienen). La localía de
 * un equipo queda siempre sola.
 */
function groupByPlayer(entries: BookingEntry[]): BookingEntry[][] {
  const out: BookingEntry[][] = [];
  const byName = new Map<string, BookingEntry[]>();
  for (const e of entries) {
    if (e.kind !== "INSCRIPCION") {
      out.push([e]);
      continue;
    }
    const key = e.name.trim().toLowerCase();
    const g = byName.get(key);
    if (g) g.push(e);
    else {
      const ng = [e];
      byName.set(key, ng);
      out.push(ng);
    }
  }
  return out;
}

/** Una inscripción (o localía) sola: el formulario de cobro de siempre. */
function SingleEntryCard({
  entry: e,
  role,
  onDone,
}: {
  entry: BookingEntry;
  role: Role;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const remaining = e.due - e.paid;
  const what = e.kind === "LOCALIA" ? "localía" : e.kind === "PARTIDO" ? "partido" : "inscripción";
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <p className="text-sm font-medium">
        {e.name}
        {e.category && <span className="text-muted-foreground"> · {e.category}</span>}
        <span className="ml-2 text-muted-foreground">
          {formatARS(e.paid)} / {formatARS(e.due)}
        </span>
        {e.due - e.paid <= 0 && (
          <span className="ml-2 rounded-full bg-emerald-100 px-2 text-xs font-semibold text-emerald-800">
            {e.kind === "LOCALIA"
              ? "Localía al día"
              : e.kind === "PARTIDO"
                ? "Partido al día"
                : "Inscripción al día"}
          </span>
        )}
      </p>
      {remaining > 0 && (
        <Button
          type="button"
          size="sm"
          className="w-fit"
          variant={open ? "outline" : "default"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Cerrar" : `Cobrar ${what} ${formatARS(remaining)}`}
        </Button>
      )}
      {open && remaining > 0 && (
        <PaymentForm
          target={{ tournamentEntryId: e.id }}
          remaining={remaining}
          label={`Cobrar ${what} a ${e.name}`}
          players={e.kind === "INSCRIPCION" ? null : e.teamSize}
          onDone={() => {
            setOpen(false);
            onDone();
          }}
        />
      )}
      {open && remaining > 0 && e.kind === "INSCRIPCION" && (
        <WaiveEntryButton
          entryId={e.id}
          name={e.name}
          remaining={remaining}
          role={role}
          onDone={() => {
            setOpen(false);
            onDone();
          }}
        />
      )}
      <PaymentsList payments={e.payments} role={role} />
    </div>
  );
}

/**
 * Las inscripciones de un jugador (una o varias categorías): un solo recuadro; cada categoría tiene
 * su detalle y abajo su botón «Cobrar». El botón abre ahí mismo el cobro de esa inscripción (saldo precargado, monto parcial y
 * segundo medio de pago, como en cualquier cobro).
 */
function PlayerEntriesCard({
  entries,
  role,
  onDone,
}: {
  entries: BookingEntry[];
  role: Role;
  onDone: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const name = entries[0].name;
  const owed = entries.reduce((a, e) => a + Math.max(0, e.due - e.paid), 0);

  return (
    <div className="grid gap-3 rounded-md border p-3" aria-label={`Inscripciones de ${name}`}>
      <p className="text-sm font-medium">
        {name}
        {owed > 0 ? (
          <span className="ml-2 text-muted-foreground">debe {formatARS(owed)}</span>
        ) : (
          <span className="ml-2 rounded-full bg-emerald-100 px-2 text-xs font-semibold text-emerald-800">
            Inscripciones al día
          </span>
        )}
      </p>
      <ul className="grid gap-2">
        {entries.map((e) => {
          const remaining = e.due - e.paid;
          const cat = e.category ?? "Inscripción";
          const open = openId === e.id;
          return (
            <li key={e.id} className="grid gap-2">
              <p className="text-sm">
                <span className="font-medium">{cat}</span>
                <span className="ml-2 text-muted-foreground">
                  {formatARS(e.paid)} / {formatARS(e.due)}
                </span>
                {remaining <= 0 && (
                  <span className="ml-2 rounded-full bg-emerald-100 px-2 text-xs font-semibold text-emerald-800">
                    Al día
                  </span>
                )}
              </p>
              {remaining > 0 && (
                <Button
                  type="button"
                  size="sm"
                  className="w-fit"
                  variant={open ? "outline" : "default"}
                  aria-expanded={open}
                  onClick={() => setOpenId(open ? null : e.id)}
                >
                  {open ? "Cerrar" : `Cobrar ${cat} ${formatARS(remaining)}`}
                </Button>
              )}
              {open && remaining > 0 && (
                <PaymentForm
                  target={{ tournamentEntryId: e.id }}
                  remaining={remaining}
                  label={`Cobrar ${cat} a ${name}`}
                  onDone={() => {
                    setOpenId(null);
                    onDone();
                  }}
                />
              )}
              {open && remaining > 0 && (
                <WaiveEntryButton
                  entryId={e.id}
                  name={`${name} (${cat})`}
                  remaining={remaining}
                  role={role}
                  onDone={() => {
                    setOpenId(null);
                    onDone();
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      <PaymentsList payments={entries.flatMap((e) => e.payments)} role={role} />
    </div>
  );
}

/** Clases e Interparque no tienen «un cliente»: el cliente es el profesor o los alumnos. */
function hasClassClient(type: string) {
  return type === "CLASE_PARTICULAR" || type === "CLASE_GRUPAL" || type === "INTERPARQUE";
}

/** Cambiar el cliente asignado al turno: sólo este día o (si es semanal) este día y los siguientes. */
function ClientEditor({ booking: b, onDone }: { booking: BookingView; onDone: () => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [client, setClient] = useState<PickedClient | null>(null);
  const [scope, setScope] = useState<"ONE" | "SERIES">("ONE");
  if (!open)
    return (
      <Button type="button" variant="outline" className="w-fit" onClick={() => setOpen(true)}>
        Cambiar cliente
      </Button>
    );
  return (
    <div className="grid gap-3 rounded-md border p-3" aria-label="Cambiar cliente">
      <ClientPicker id="chg-client" label="Cliente del turno" value={client} onChange={setClient} />
      {b.seriesId && (
        <fieldset className="grid gap-1.5 text-sm" aria-label="Alcance del cambio de cliente">
          <legend className="font-medium">Este turno se repite cada semana. ¿Aplicar a…?</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="chg-scope"
              checked={scope === "ONE"}
              onChange={() => setScope("ONE")}
            />
            Solo este día
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="chg-scope"
              checked={scope === "SERIES"}
              onChange={() => setScope("SERIES")}
            />
            Este día y todos los siguientes (para siempre)
          </label>
        </fieldset>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>
          Cancelar
        </Button>
        <Button
          type="button"
          disabled={pending || !client}
          onClick={() =>
            start(async () => {
              if (!client) return;
              if (b.seriesId && scope === "SERIES") {
                const r = await editSeriesAction({
                  seriesId: b.seriesId,
                  fromDate: b.date,
                  clientId: client.id,
                });
                if (!r.ok) return void toast.error(r.error);
                if (!r.data.applied)
                  return void toast.error("No se pudo cambiar el cliente de la serie.");
                toast.success("Cliente cambiado desde este día en adelante.");
              } else {
                const r = await assignBookingClientAction(b.id, client.id);
                if (!r.ok) return void toast.error(r.error);
                toast.success("Cliente actualizado.");
              }
              router.refresh();
              onDone();
            })
          }
        >
          Guardar cambio de cliente
        </Button>
      </div>
    </div>
  );
}

/** Mover el turno de cancha y/o de horario con listas (alternativa al arrastre, sobre todo en celular). */
function MoveEditor({
  booking: b,
  courts,
  openMin,
  closeMin,
  onDone,
}: {
  booking: BookingView;
  courts: { id: string; name: string }[];
  openMin: number;
  closeMin: number;
  onDone: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [courtId, setCourtId] = useState(b.courtId);
  const [startMin, setStartMin] = useState(String(b.startMin));
  const [dur, setDur] = useState(b.endMin - b.startMin);
  // Turno que se repite cada semana: ¿el cambio es sólo para este día o para toda la serie desde acá?
  const [scope, setScope] = useState<"ONE" | "SERIES">("ONE");
  // Duraciones posibles desde el inicio elegido (incluye la actual aunque sea menor al mínimo).
  const durs = [
    ...new Set([b.endMin - b.startMin, ...durationOptions(Number(startMin), closeMin)]),
  ].sort((x, y) => x - y);
  const starts: number[] = [];
  for (let m = openMin; m + dur <= closeMin; m += 30) starts.push(m);
  if (!open)
    return (
      <Button type="button" variant="outline" className="w-fit" onClick={() => setOpen(true)}>
        Cambiar cancha, horario o duración
      </Button>
    );
  return (
    <div className="grid gap-3 rounded-md border p-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="mv-court">Cancha</Label>
          <Select id="mv-court" value={courtId} onChange={(e) => setCourtId(e.target.value)}>
            {courts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="mv-start">Desde</Label>
          <Select id="mv-start" value={startMin} onChange={(e) => setStartMin(e.target.value)}>
            {starts.map((m) => (
              <option key={m} value={m}>
                {minToHHmm(m)}–{minToHHmm(m + dur)}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="mv-dur">Duración</Label>
          <Select id="mv-dur" value={dur} onChange={(e) => setDur(Number(e.target.value))}>
            {durs.map((d) => (
              <option key={d} value={d}>
                {formatDuration(d)} h
              </option>
            ))}
          </Select>
        </div>
      </div>
      {b.seriesId && !b.groupId && (
        <fieldset className="grid gap-1.5 text-sm" aria-label="Alcance del cambio">
          <legend className="font-medium">Este turno se repite cada semana. ¿Aplicar a…?</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="mv-scope"
              checked={scope === "ONE"}
              onChange={() => setScope("ONE")}
            />
            Solo este día
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="mv-scope"
              checked={scope === "SERIES"}
              onChange={() => setScope("SERIES")}
            />
            Este día y todos los siguientes (para siempre)
          </label>
        </fieldset>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>
          Cancelar
        </Button>
        <Button
          type="button"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const s = Number(startMin);
              if (b.seriesId && scope === "SERIES") {
                const r = await editSeriesAction({
                  seriesId: b.seriesId,
                  fromDate: b.date,
                  courtId,
                  startMin: s,
                  endMin: s + dur,
                });
                if (!r.ok) return void toast.error(r.error);
                if (!r.data.applied) {
                  const fechas = r.data.conflicts.map((c) => c.date).join(", ");
                  return void toast.error(
                    `No se pudo cambiar toda la serie: hay conflictos el ${fechas}.`,
                  );
                }
                toast.success("Serie actualizada desde este día.");
                router.refresh();
                onDone();
                return;
              }
              const r = await moveBookingAction(b.id, { courtId, startMin: s, endMin: s + dur });
              if (r.ok) {
                toast.success("Turno actualizado.");
                router.refresh();
                onDone();
              } else toast.error(r.error);
            })
          }
        >
          Guardar
        </Button>
      </div>
    </div>
  );
}
