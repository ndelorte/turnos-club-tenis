"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  durationOptions,
  formatDateLong,
  formatDuration,
  minToHHmm,
  slotStarts,
} from "@/domain/time";
import {
  BOOKING_TYPE_LABELS,
  MATCH_FORMAT_LABELS,
  type MatchFormat,
  type Role,
} from "@/domain/types";
import { formatARS, parseARS } from "@/lib/format";
import { MatchPlayersFields } from "./player-picker";
import { matchPlayersText } from "@/domain/names";
import { ClientPicker, type PickedClient } from "./client-picker";
import {
  createBookingAction,
  createTournamentMatchAction,
  suggestPriceAction,
  tournamentNamesAction,
  tournamentPlayersAction,
  tournamentTeamsAction,
} from "@/app/(app)/actions";
import { createSeriesAction } from "@/app/(app)/fijos/actions";
import { ConfirmDialog } from "./confirm-dialog";
import { SeriesConflicts } from "./series-conflicts";
import { WeeklyRepeatFields, type RepeatState } from "./weekly-repeat-fields";
import type { DateConflict } from "@/server/recurring";

export interface CourtOpt {
  id: string;
  name: string;
}
export interface TrainingPlanOpt {
  key: string;
  label: string;
  price: number;
}
export interface CoachOpt {
  id: string;
  name: string;
}

export interface NewSlot {
  courtId: string;
  startMin: number;
}

const MANUAL = ["DIA", "CLASE_PARTICULAR", "CLASE_GRUPAL", "INTERPARQUE", "ANULADA"] as const;
/** Partidos de torneo: opciones del selector de tipo → formato del torneo. */
const MATCH_TYPES = {
  TORNEO_MENSUAL: "MENSUAL",
  TORNEO_EQUIPOS: "EQUIPOS",
} as const satisfies Record<string, MatchFormat>;
type MatchType = keyof typeof MATCH_TYPES;
type FormType = (typeof MANUAL)[number] | MatchType;

export function NewBookingDialog({
  slot,
  date,
  courts,
  coaches,
  openMin,
  closeMin,
  role,
  defaultMonthlyPrice = 0,
  trainingPlans = [],
  onClose,
}: {
  slot: NewSlot | null;
  date: string;
  courts: CourtOpt[];
  coaches: CoachOpt[];
  openMin: number;
  closeMin: number;
  role: Role;
  defaultMonthlyPrice?: number;
  trainingPlans?: TrainingPlanOpt[];
  onClose: () => void;
}) {
  return (
    <Dialog open={!!slot} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        {slot && (
          <Form
            key={`${slot.courtId}-${slot.startMin}-${date}`}
            slot={slot}
            date={date}
            courts={courts}
            coaches={coaches}
            openMin={openMin}
            closeMin={closeMin}
            role={role}
            defaultMonthlyPrice={defaultMonthlyPrice}
            trainingPlans={trainingPlans}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Form({
  slot,
  date,
  courts,
  coaches,
  openMin,
  closeMin,
  role,
  defaultMonthlyPrice,
  trainingPlans,
  onClose,
}: {
  slot: NewSlot;
  date: string;
  courts: CourtOpt[];
  coaches: CoachOpt[];
  openMin: number;
  closeMin: number;
  role: Role;
  defaultMonthlyPrice: number;
  trainingPlans: TrainingPlanOpt[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [formType, setFormType] = useState<FormType>("DIA");
  const matchFormat = formType in MATCH_TYPES ? MATCH_TYPES[formType as MatchType] : null;
  // Para todo lo que no es partido de torneo el tipo es uno de los manuales.
  const type = (matchFormat ? "DIA" : formType) as (typeof MANUAL)[number];
  const [tName, setTName] = useState("");
  const [category, setCategory] = useState("");
  const [players, setPlayers] = useState("");
  // Torneo por equipos: capitán (queda con la deuda de la localía) y tamaño del equipo.
  const [teamName, setTeamName] = useState("");
  const [teams, setTeams] = useState<
    {
      name: string;
      category: string | null;
      captain: { id: string; name: string };
      teamSize: number;
      liga?: boolean;
    }[]
  >([]);
  // Liga: el otro equipo del partido (no hay localía: los dos pagan por igual).
  const [awayTeam, setAwayTeam] = useState("");
  const [captain, setCaptain] = useState<PickedClient | null>(null);
  const [teamSize, setTeamSize] = useState(6);
  const [names, setNames] = useState<string[]>([]);
  // Los (hasta) 2 jugadores del partido: Interparque = cualquier cliente; torneo mensual = inscriptos del torneo.
  const [player1, setPlayer1] = useState<PickedClient | null>(null);
  const [player2, setPlayer2] = useState<PickedClient | null>(null);
  const [tPlayers, setTPlayers] = useState<{ id: string; name: string }[]>([]);
  // Torneo mensual: 4 lugares (single usa los 2 primeros; dobles, pareja 1 = 1-2 y pareja 2 = 3-4).
  const [slots, setSlots] = useState(["", "", "", ""]);
  const [doubles, setDoubles] = useState(false);
  const [courtId, setCourtId] = useState(slot.courtId);
  // Torneo por equipos: cantidad de canchas del encuentro (suelen ser 3), consecutivas desde `courtId`.
  const [courtCount, setCourtCount] = useState(3);
  const [startMin, setStartMin] = useState(slot.startMin);
  const [duration, setDuration] = useState(60);
  const [client, setClient] = useState<PickedClient | null>(null);
  // Turno del día sin cliente registrado: nombre temporal que se ve en la reserva.
  const [tempName, setTempName] = useState("");
  const [coachId, setCoachId] = useState("");
  const [capacity, setCapacity] = useState("6");
  const [notes, setNotes] = useState("");
  const [lights, setLights] = useState(false);
  const [priceText, setPriceText] = useState("");
  const [warning, setWarning] = useState(false);
  const [repeat, setRepeat] = useState<RepeatState>({ enabled: false, until: "" });
  const [monthly, setMonthly] = useState(false);
  const [monthlyText, setMonthlyText] = useState(String(defaultMonthlyPrice));
  const [plan, setPlan] = useState("");
  const planPrice = trainingPlans.find((p) => p.key === plan)?.price ?? defaultMonthlyPrice;
  const [conflicts, setConflicts] = useState<DateConflict[] | null>(null);
  // Cancha libre ofrecida cuando la elegida está ocupada en algunas fechas de la serie.
  const [swapCourt, setSwapCourt] = useState<{ id: string; name: string; dates: number } | null>(
    null,
  );

  const multiCourt = matchFormat === "EQUIPOS";
  const courtIdx = Math.max(
    0,
    courts.findIndex((c) => c.id === courtId),
  );
  const maxCourts = courts.length - courtIdx;
  const effectiveCourtCount = multiCourt ? Math.min(courtCount, maxCourts) : 1;
  const usedCourts = courts.slice(courtIdx, courtIdx + effectiveCourtCount);

  const durations = durationOptions(startMin, closeMin);
  const effectiveDuration = durations.includes(duration) ? duration : (durations[0] ?? 60);
  const endMin = startMin + effectiveDuration;

  // Duración sugerida por formato (se puede cambiar): mensual 1:30 h, por equipos 2 h.
  useEffect(() => {
    if (matchFormat === "MENSUAL") setDuration(90);
    else if (matchFormat === "EQUIPOS") setDuration(120);
  }, [matchFormat]);

  // Torneo mensual: los jugadores a elegir son los inscriptos en el torneo escrito.
  useEffect(() => {
    if (matchFormat !== "MENSUAL" || !tName.trim()) {
      setTPlayers([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      tournamentPlayersAction(tName).then((r) => {
        if (cancelled || !r.ok) return;
        setTPlayers(r.data);
        // Cambió el torneo: se sueltan los jugadores elegidos que no están inscriptos en este.
        setSlots((all) => all.map((v) => (r.data.some((p) => p.id === v) ? v : "")));
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [matchFormat, tName]);

  useEffect(() => {
    if (!matchFormat) return;
    let cancelled = false;
    tournamentNamesAction(matchFormat).then((r) => {
      if (!cancelled && r.ok) setNames(r.data);
    });
    return () => {
      cancelled = true;
    };
  }, [matchFormat]);

  // Torneo por equipos: equipos ya cargados del torneo escrito (para no repetir capitán y tamaño).
  useEffect(() => {
    if (matchFormat !== "EQUIPOS" || !tName.trim()) return void setTeams([]);
    let cancelled = false;
    const timer = setTimeout(() => {
      tournamentTeamsAction(tName).then((r) => {
        if (!cancelled && r.ok) setTeams(r.data);
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [matchFormat, tName]);
  const knownTeam = teams.find(
    (x) => x.name.trim().toLowerCase() === teamName.trim().toLowerCase(),
  );
  // Liga: los equipos ya están cargados en el torneo; se eligen los dos del partido (misma categoría).
  const isLiga = multiCourt && teams.some((x) => x.liga);
  const rivals = teams.filter(
    (x) => x.name !== knownTeam?.name && (!knownTeam || x.category === knownTeam.category),
  );
  const knownAway = isLiga ? rivals.find((x) => x.name === awayTeam) : undefined;

  useEffect(() => {
    if (matchFormat || type === "ANULADA") return;
    let cancelled = false;
    suggestPriceAction({
      type,
      startMin,
      endMin,
      lights,
      coachId: coachId || null,
      date,
    }).then((r) => {
      if (cancelled || !r.ok) return;
      setWarning(r.data.warning === "SIN_TARIFA");
      setPriceText(String(r.data.price));
    });
    return () => {
      cancelled = true;
    };
  }, [type, matchFormat, startMin, endMin, lights, coachId, date]);

  const isAdmin = role === "ADMIN";

  function submit(confirmPast = false, skipConflicts = false, courtOverride?: string) {
    if (matchFormat) {
      start(async () => {
        const r = await createTournamentMatchAction({
          format: matchFormat,
          tournamentName: tName,
          category: category || null,
          players: isLiga ? null : players || null,
          ...(multiCourt
            ? {
                teamName,
                ...(isLiga ? { awayTeamName: knownAway?.name ?? null } : {}),
                // Un equipo ya cargado usa su capitán y tamaño; sólo el nuevo los lleva.
                ...(knownTeam ? {} : { captainId: captain?.id ?? null, teamSize }),
              }
            : {}),
          courtId,
          courtCount: effectiveCourtCount,
          date,
          startMin,
          endMin,
          ...(matchFormat === "MENSUAL"
            ? { playerIds: slots.filter((x, i, a) => x && a.indexOf(x) === i) }
            : {}),
          confirmPast: confirmPast || undefined,
        });
        if (r.ok) {
          toast.success(
            r.data.courtNames.length > 1
              ? `Encuentro cargado en ${r.data.courtNames.join(", ")}.`
              : "Partido cargado.",
          );
          router.refresh();
          onClose();
        } else if (
          (r.details as { needsPastConfirmation?: boolean } | undefined)?.needsPastConfirmation
        ) {
          if (window.confirm("El turno está en el pasado. ¿Crearlo igual?")) submit(true);
        } else toast.error(r.error);
      });
      return;
    }
    // Un turno fijo (se repite) necesita un cliente registrado; uno de un solo día puede llevar un
    // nombre temporal.
    if (type === "DIA" && repeat.enabled && !client)
      return void toast.error("Los turnos fijos necesitan un cliente registrado.");
    const payload = {
      courtId: courtOverride ?? courtId,
      tempName: type === "DIA" && !repeat.enabled && !client ? tempName.trim() || null : null,
      date,
      startMin,
      endMin,
      type,
      clientId:
        type === "CLASE_GRUPAL" || type === "INTERPARQUE" || type === "ANULADA"
          ? null
          : (client?.id ?? null),
      coachId:
        type === "DIA" || type === "INTERPARQUE" || type === "ANULADA" ? null : coachId || null,
      capacity: type === "CLASE_GRUPAL" ? Number(capacity) || null : null,
      lights: type === "DIA" ? lights : false,
      notes: notes || null,
      price: parseARS(priceText) ?? undefined,
      confirmPast: confirmPast || undefined,
    };
    start(async () => {
      if (repeat.enabled) {
        const r = await createSeriesAction({
          ...payload,
          type: type === "DIA" ? "FIJO" : type,
          lights: type === "DIA" && lights,
          weekday: new Date(date + "T12:00:00Z").getUTCDay(),
          validFrom: date,
          validUntil: repeat.until || null,
          billing: type === "CLASE_GRUPAL" && monthly ? "MENSUAL" : undefined,
          plan: type === "CLASE_GRUPAL" && monthly && plan ? plan : undefined,
          monthlyPrice:
            type === "CLASE_GRUPAL" && monthly && isAdmin
              ? (parseARS(monthlyText) ?? undefined)
              : undefined,
          skipConflicts,
        });
        if (!r.ok) return void toast.error(r.error);
        if (!r.data.applied) {
          setConflicts(r.data.conflicts);
          // Hay otra cancha libre en todo ese horario: se ofrece el cambio de cancha.
          const alt = r.data.alternativeCourts?.[0];
          if (alt && !skipConflicts) setSwapCourt({ ...alt, dates: r.data.conflicts.length });
          return;
        }
        toast.success(`Serie creada: ${r.data.created} turnos.`);
        router.refresh();
        onClose();
        return;
      }
      const r = await createBookingAction({
        ...payload,
        ...(type === "INTERPARQUE"
          ? {
              playerIds: [player1?.id, player2?.id].filter(
                (x, i, a): x is string => !!x && a.indexOf(x) === i,
              ),
            }
          : {}),
      });
      if (r.ok) {
        toast.success("Turno creado.");
        router.refresh();
        onClose();
      } else if (
        (r.details as { needsPastConfirmation?: boolean } | undefined)?.needsPastConfirmation
      ) {
        if (window.confirm("El turno está en el pasado. ¿Crearlo igual?")) submit(true);
      } else toast.error(r.error);
    });
  }

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>Nuevo turno</DialogTitle>
        <p className="text-sm text-muted-foreground">{formatDateLong(date)}</p>
      </DialogHeader>

      <div className="grid gap-2">
        <Label htmlFor="nb-type">Tipo</Label>
        <Select
          id="nb-type"
          value={formType}
          onChange={(e) => setFormType(e.target.value as FormType)}
        >
          {MANUAL.filter((t) => t !== "ANULADA" || isAdmin).map((t) => (
            <option key={t} value={t}>
              {BOOKING_TYPE_LABELS[t]}
            </option>
          ))}
          {(Object.keys(MATCH_TYPES) as MatchType[]).map((t) => (
            <option key={t} value={t}>
              {MATCH_FORMAT_LABELS[MATCH_TYPES[t]]}
            </option>
          ))}
        </Select>
      </div>

      {matchFormat && (
        <div className="grid gap-3">
          <div className="grid gap-2">
            <Label htmlFor="nb-tname">Nombre del torneo</Label>
            <Input
              id="nb-tname"
              list="nb-tnames"
              value={tName}
              onChange={(e) => setTName(e.target.value)}
              maxLength={120}
              autoComplete="off"
              required
            />
            <datalist id="nb-tnames">
              {names.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="nb-category">Categoría</Label>
            <Input
              id="nb-category"
              placeholder="ej. damas +40A, segunda, final"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              maxLength={80}
            />
          </div>
          {matchFormat === "MENSUAL" && (
            <div className="grid gap-2 rounded-md border p-3">
              <p className="text-sm font-medium">Jugadores del partido (inscriptos en el torneo)</p>
              {tPlayers.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {tName.trim()
                    ? "Este torneo todavía no tiene jugadores inscriptos: anotalos en Torneos > detalle."
                    : "Elegí el torneo para ver sus jugadores."}
                </p>
              ) : (
                <MatchPlayersFields
                  idPrefix="nb"
                  players={tPlayers}
                  slots={slots}
                  doubles={doubles}
                  onDoublesChange={setDoubles}
                  onSlotsChange={(next) => {
                    // El texto «Jugadores» sigue a los elegidos mientras no se escriba otra cosa.
                    const nameOf = (id: string) => tPlayers.find((p) => p.id === id)?.name ?? "";
                    const prev = matchPlayersText(slots.map(nameOf), doubles);
                    if (!players.trim() || players === prev)
                      setPlayers(matchPlayersText(next.map(nameOf), doubles));
                    setSlots(next);
                  }}
                />
              )}
            </div>
          )}
          {/* Liga: se juega toda en el club, entre dos equipos del torneo: no hay club rival. */}
          {!isLiga && (
            <div className="grid gap-2">
              <Label htmlFor="nb-players">
                {matchFormat === "EQUIPOS" ? "Club rival" : "Jugadores"}
              </Label>
              <Input
                id="nb-players"
                placeholder={
                  matchFormat === "EQUIPOS" ? "vs ClubRival" : "ej. Pérez / Gómez vs Díaz / Ruiz"
                }
                value={players}
                onChange={(e) => setPlayers(e.target.value)}
                maxLength={200}
              />
            </div>
          )}
        </div>
      )}

      {multiCourt && (
        <div className="grid gap-3 rounded-md border p-3">
          <div className="grid gap-2">
            <Label htmlFor="nb-team">{isLiga ? "Equipo 1" : "Equipo local"}</Label>
            <Input
              id="nb-team"
              list="nb-teams"
              placeholder="ej. Caballeros +40 A"
              value={teamName}
              onChange={(e) => setTeamName(e.target.value)}
              maxLength={120}
              autoComplete="off"
              required
            />
            <datalist id="nb-teams">
              {teams.map((x) => (
                <option key={x.name} value={x.name} />
              ))}
            </datalist>
          </div>
          {isLiga ? (
            <>
              <div className="grid gap-2">
                <Label htmlFor="nb-away-team">Equipo 2</Label>
                <Select
                  id="nb-away-team"
                  value={knownAway?.name ?? ""}
                  disabled={!knownTeam}
                  onChange={(e) => setAwayTeam(e.target.value)}
                  required
                >
                  <option value="">
                    {knownTeam ? "Elegí el otro equipo" : "Primero elegí el equipo 1"}
                  </option>
                  {rivals.map((x) => (
                    <option key={x.name} value={x.name}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </div>
              <p className="text-sm text-muted-foreground" data-testid="team-liga">
                {knownTeam
                  ? `Liga${knownTeam.category ? ` · ${knownTeam.category}` : ""}: los clientes son los dos capitanes` +
                    ` (${knownTeam.captain.name}${knownAway ? ` y ${knownAway.captain.name}` : ""}); cada equipo paga su parte del partido.`
                  : "Liga: elegí un equipo ya cargado en el torneo (se cargan desde Torneos)."}
              </p>
            </>
          ) : knownTeam ? (
            <p className="text-sm text-muted-foreground" data-testid="team-known">
              Capitán {knownTeam.captain.name} · equipo de {knownTeam.teamSize} jugadores: la
              localía queda como su deuda.
            </p>
          ) : (
            <>
              <ClientPicker
                id="nb-captain"
                value={captain}
                onChange={setCaptain}
                label="Capitán del equipo nuevo (se le carga la localía)"
              />
              <div className="grid gap-2">
                <Label htmlFor="nb-team-size">Jugadores del equipo</Label>
                <Select
                  id="nb-team-size"
                  value={teamSize}
                  onChange={(e) => setTeamSize(Number(e.target.value))}
                >
                  <option value={6}>6 jugadores</option>
                  <option value={4}>4 jugadores</option>
                </Select>
              </div>
            </>
          )}
        </div>
      )}

      {multiCourt && (
        <div className="grid gap-2">
          <Label htmlFor="nb-court-count">Canchas</Label>
          <Select
            id="nb-court-count"
            value={effectiveCourtCount}
            onChange={(e) => setCourtCount(Number(e.target.value))}
          >
            {Array.from({ length: maxCourts }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? "cancha" : "canchas"}
              </option>
            ))}
          </Select>
          <p className="text-sm text-muted-foreground">
            Ocupa: {usedCourts.map((c) => c.name).join(", ")}
          </p>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        <div className="grid gap-2">
          <Label htmlFor="nb-court">
            {multiCourt && effectiveCourtCount > 1 ? "Desde cancha" : "Cancha"}
          </Label>
          <Select id="nb-court" value={courtId} onChange={(e) => setCourtId(e.target.value)}>
            {courts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="nb-start">Inicio</Label>
          <Select
            id="nb-start"
            value={startMin}
            onChange={(e) => setStartMin(Number(e.target.value))}
          >
            {slotStarts(openMin, closeMin).map((m) => (
              <option key={m} value={m}>
                {minToHHmm(m)}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="nb-dur">Duración</Label>
          <Select
            id="nb-dur"
            value={effectiveDuration}
            onChange={(e) => setDuration(Number(e.target.value))}
          >
            {durations.map((d) => (
              <option key={d} value={d}>
                {formatDuration(d)} h
              </option>
            ))}
          </Select>
        </div>
      </div>
      <p className="-mt-2 text-sm text-muted-foreground">
        {minToHHmm(startMin)} a {minToHHmm(endMin)}
      </p>

      {type === "INTERPARQUE" && (
        <div className="grid gap-3 rounded-md border p-3">
          <p className="text-sm font-medium">Jugadores (cada uno paga su parte)</p>
          <ClientPicker id="nb-ip1" value={player1} onChange={setPlayer1} label="Jugador 1" />
          <ClientPicker id="nb-ip2" value={player2} onChange={setPlayer2} label="Jugador 2" />
        </div>
      )}

      {!matchFormat && type !== "CLASE_GRUPAL" && type !== "INTERPARQUE" && type !== "ANULADA" && (
        <ClientPicker
          value={client}
          onChange={setClient}
          label={
            type === "CLASE_PARTICULAR"
              ? "Alumno (opcional, la cancha queda a cargo del profesor)"
              : "Cliente"
          }
        />
      )}

      {!matchFormat && type === "DIA" && !client && !repeat.enabled && (
        <div className="grid gap-2">
          <Label htmlFor="nb-temp">Nombre temporal (opcional)</Label>
          <Input
            id="nb-temp"
            value={tempName}
            maxLength={80}
            autoComplete="off"
            placeholder="Si no es un cliente registrado, ej. «Juan (amigo de Pérez)»"
            onChange={(e) => setTempName(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            Se ve en la reserva. Después podés asignarle un cliente registrado.
          </p>
        </div>
      )}
      {!matchFormat && type === "DIA" && repeat.enabled && (
        <p className="text-sm font-medium text-amber-800">
          Los turnos fijos necesitan un cliente registrado.
        </p>
      )}

      {type !== "DIA" && type !== "INTERPARQUE" && type !== "ANULADA" && (
        <div className="grid gap-2">
          <Label htmlFor="nb-coach">Profesor</Label>
          <Select
            id="nb-coach"
            value={coachId}
            onChange={(e) => setCoachId(e.target.value)}
            required
          >
            <option value="">Elegir…</option>
            {coaches.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
      )}

      {type === "CLASE_GRUPAL" && (
        <div className="grid gap-2">
          <Label htmlFor="nb-cap">Cupo</Label>
          <Input
            id="nb-cap"
            type="number"
            min={1}
            max={100}
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
          />
        </div>
      )}

      {type === "DIA" && !matchFormat && (
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={lights}
            onChange={(e) => setLights(e.target.checked)}
            className="size-4"
          />
          Con luz
        </label>
      )}

      {!matchFormat && type !== "CLASE_GRUPAL" && type !== "ANULADA" && (
        <div className="grid gap-2">
          <Label htmlFor="nb-price">
            {type === "INTERPARQUE" ? "Precio por jugador" : "Precio"}
          </Label>
          <Input
            id="nb-price"
            inputMode="numeric"
            value={priceText}
            onChange={(e) => setPriceText(e.target.value)}
          />
          {warning && (
            <p className="text-sm font-medium text-amber-700" role="status">
              Sin tarifa configurada para este turno: el precio queda en $ 0.
            </p>
          )}
        </div>
      )}

      {!matchFormat && (
        <div className="grid gap-2">
          <Label htmlFor="nb-notes">{type === "ANULADA" ? "Motivo" : "Notas"}</Label>
          <Textarea
            id="nb-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={type === "ANULADA" ? 80 : 500}
            placeholder={type === "ANULADA" ? "ej. lluvia, mantenimiento, evento" : undefined}
            required={type === "ANULADA"}
          />
        </div>
      )}

      {!matchFormat && type !== "INTERPARQUE" && (
        <WeeklyRepeatFields value={repeat} onChange={setRepeat} />
      )}
      {!matchFormat && repeat.enabled && type === "CLASE_GRUPAL" && (
        <div className="grid gap-2 rounded-md border p-3">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="size-4"
              checked={monthly}
              onChange={(e) => setMonthly(e.target.checked)}
            />
            Se cobra una cuota mensual por alumno (entrenamiento)
          </label>
          {monthly && trainingPlans.length > 0 && (
            <div className="grid gap-1.5">
              <Label htmlFor="nb-plan">Plan de entrenamiento</Label>
              <Select
                id="nb-plan"
                value={plan}
                onChange={(e) => {
                  setPlan(e.target.value);
                  const p = trainingPlans.find((x) => x.key === e.target.value);
                  setMonthlyText(String(p?.price ?? defaultMonthlyPrice));
                }}
              >
                <option value="">Sin plan (cuota sugerida)</option>
                {trainingPlans.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label} · {formatARS(p.price)}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {monthly &&
            (isAdmin ? (
              <div className="grid gap-1.5">
                <Label htmlFor="nb-monthly">Cuota mensual por alumno</Label>
                <Input
                  id="nb-monthly"
                  inputMode="numeric"
                  value={monthlyText}
                  onChange={(e) => setMonthlyText(e.target.value)}
                />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                Cuota mensual: {formatARS(planPrice)} por alumno.
              </p>
            ))}
        </div>
      )}

      {conflicts && <SeriesConflicts conflicts={conflicts} />}
      <ConfirmDialog
        open={!!swapCourt}
        title="Cambiar de cancha"
        message={
          swapCourt
            ? `${courts.find((c) => c.id === courtId)?.name ?? "La cancha elegida"} está ocupada en ${swapCourt.dates} ${swapCourt.dates === 1 ? "fecha" : "fechas"} de ese horario, pero ${swapCourt.name} está libre en todas. ¿Reservar en ${swapCourt.name}?`
            : ""
        }
        yesLabel="Sí, cambiar de cancha"
        noLabel="No"
        pending={pending}
        onNo={() => setSwapCourt(null)}
        onYes={() => {
          const alt = swapCourt;
          setSwapCourt(null);
          if (!alt) return;
          setCourtId(alt.id);
          setConflicts(null);
          submit(false, false, alt.id);
        }}
      />

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        {conflicts && (
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={() => submit(false, true)}
          >
            Crear salteando conflictos
          </Button>
        )}
        <Button type="submit" size="lg" disabled={pending}>
          {pending
            ? "Guardando…"
            : matchFormat
              ? "Crear turno"
              : repeat.enabled
                ? "Crear serie"
                : "Crear turno"}
        </Button>
      </DialogFooter>
    </form>
  );
}
