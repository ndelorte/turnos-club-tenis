"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateShort } from "@/domain/time";
import {
  PAYMENT_STATUS_LABELS,
  canManageTournaments,
  type PaymentStatus,
  type Role,
} from "@/domain/types";
import { PAYMENT_BADGE } from "@/lib/constants";
import { CategoryEnroll } from "./category-enroll";
import { WebImportButton } from "./web-import-dialog";
import { LigaImportButton } from "./liga-import-dialog";
import { LigaConvertButton } from "./liga-convert-dialog";
import { TeamsPanel, type TeamRow } from "./teams-panel";
import { formatARS } from "@/lib/format";
import { ClientPicker, type PickedClient } from "@/components/client-picker";
import { PaymentForm } from "@/components/payment-form";
import { PaymentsList, type PaymentRow } from "@/components/payments-list";
import { WaiveEntryButton } from "@/components/waive-entry-button";
import { addEntryAction, removeEntryAction } from "../actions";

const NO_CATEGORY = "Sin categoría";

interface Props {
  role: Role;
  tournament: {
    id: string;
    name: string;
    kind: string;
    format: string | null;
    master?: boolean;
    /** Liga por equipos: inscripción por equipo y partido pago por los dos equipos. */
    liga?: boolean;
    startDate: string;
    endDate: string;
    entryFee: number;
  };
  entries: {
    id: string;
    category: string | null;
    modality: string | null;
    level: string | null;
    pairId: string | null;
    teamId?: string | null;
    /** Equipos: partido al que corresponde (sin partido = inscripción del equipo a la liga). */
    bookingId?: string | null;
    /** Localía de un partido cancelado: no se cobra. */
    cancelled?: boolean;
    discountPct: number | null;
    fee: number;
    clients: PickedClient[];
    name: string;
    paid: number;
    status: PaymentStatus;
    payments: PaymentRow[];
  }[];
  teams: TeamRow[];
}

/** Torneo mensual: se cargan jugadores por categoría; la inscripción queda como deuda de cada jugador. */
export function TournamentDetail({ role, tournament: t, entries, teams }: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [client, setClient] = useState<PickedClient | null>(null);
  const [category, setCategory] = useState("");
  const canEdit = canManageTournaments(role);
  const isTeams = t.kind === "EQUIPOS";
  // Localía: se cobra en partes, un pago por jugadora del equipo (6 o 4).
  const teamSizeOf = new Map(teams.map((x) => [x.id, x.teamSize]));
  const byCategories = t.format === "MENSUAL"; // inscripción por categoría (single, dobles, dobles mixto)
  // Dobles: el nombre de la pareja de cada jugador.
  const partnerOf = new Map<string, string>();
  for (const e of entries)
    if (e.pairId)
      partnerOf.set(
        e.id,
        entries
          .filter((x) => x.pairId === e.pairId && x.id !== e.id)
          .map((x) => x.name)
          .join(", "),
      );
  const categories = [...new Set(entries.map((e) => e.category).filter((c): c is string => !!c))];
  const groups = new Map<string, Props["entries"]>();
  for (const e of entries) {
    const k = e.category ?? NO_CATEGORY;
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  const done = (msg: string) => {
    toast.success(msg);
    router.refresh();
  };

  return (
    <div className="grid gap-6">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">{t.name}</h1>
        {byCategories && t.master && <Badge variant="secondary">Torneo Master</Badge>}
        {t.liga && <Badge variant="secondary">Liga por equipos</Badge>}
        <span className="text-sm text-muted-foreground">
          {formatDateShort(t.startDate)} → {formatDateShort(t.endDate)}
          {!isTeams && !byCategories && <> · inscripción {formatARS(t.entryFee)} por jugador</>}
        </span>
      </header>

      {isTeams ? (
        <>
          {t.liga && canEdit && (
            <div className="flex flex-wrap gap-2">
              <LigaImportButton tournamentId={t.id} />
              <LigaConvertButton tournamentId={t.id} />
            </div>
          )}
          <TeamsPanel tournamentId={t.id} teams={teams} canEdit={canEdit} liga={!!t.liga} />
        </>
      ) : !canEdit ? null : byCategories ? (
        <>
          {t.master && <WebImportButton tournamentId={t.id} />}
          <CategoryEnroll tournamentId={t.id} />
        </>
      ) : (
        <form
          className="grid gap-3 rounded-lg border bg-card p-4"
          aria-label="Agregar jugador"
          onSubmit={(e) => {
            e.preventDefault();
            if (!client) return void toast.error("Elegí el jugador.");
            start(async () => {
              const r = await addEntryAction({
                tournamentId: t.id,
                clientIds: [client.id],
                category: category || null,
              });
              if (r.ok) {
                setClient(null);
                done("Jugador agregado: la inscripción queda como deuda.");
              } else toast.error(r.error);
            });
          }}
        >
          <ClientPicker
            key={client?.id ?? "none"}
            id="en-client"
            label="Jugador"
            value={client}
            onChange={setClient}
          />
          <div className="grid gap-2">
            <Label htmlFor="en-category">Categoría</Label>
            <Input
              id="en-category"
              list="en-categories"
              value={category}
              placeholder="ej. damas +40A"
              maxLength={80}
              autoComplete="off"
              onChange={(e) => setCategory(e.target.value)}
            />
            <datalist id="en-categories">
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <Button type="submit" disabled={pending} className="w-fit">
            Agregar jugador
          </Button>
        </form>
      )}

      {entries.length === 0 ? (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
          {t.liga
            ? "Sin inscripciones ni partidos cargados todavía."
            : isTeams
              ? "Sin localías cargadas todavía."
              : "Sin jugadores todavía."}
        </p>
      ) : (
        [...groups.entries()].map(([cat, list]) => (
          <section key={cat} className="rounded-lg border bg-card" aria-label={cat}>
            <h2 className="border-b p-3 font-semibold">
              {cat} ({list.length})
            </h2>
            <ul className="divide-y">
              {list.map((e) => (
                <li
                  key={e.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
                >
                  <p className="font-medium">
                    {isTeams
                      ? e.name
                      : e.clients.length
                        ? e.clients.map((c) => c.name).join(", ")
                        : e.name}
                    {partnerOf.get(e.id) ? (
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        · con {partnerOf.get(e.id)}
                      </span>
                    ) : null}
                  </p>
                  <div className="flex items-center gap-2">
                    {e.discountPct ? (
                      <span className="text-xs text-muted-foreground">{e.discountPct}% off</span>
                    ) : null}
                    <span>
                      {formatARS(e.paid)} / {formatARS(e.fee)}
                    </span>
                    <Badge variant={PAYMENT_BADGE[e.status]}>
                      {PAYMENT_STATUS_LABELS[e.status]}
                    </Badge>
                    {/* La inscripción de un equipo a la liga se quita quitando el equipo. */}
                    {canEdit && e.paid === 0 && !(t.liga && !e.bookingId) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="pointer-coarse:h-11"
                        disabled={pending}
                        onClick={() =>
                          start(async () => {
                            const r = await removeEntryAction(t.id, e.id);
                            if (r.ok) done(e.pairId ? "Pareja quitada." : "Jugador quitado.");
                            else toast.error(r.error);
                          })
                        }
                      >
                        {e.pairId ? "Quitar pareja" : "Quitar"}
                      </Button>
                    )}
                  </div>
                  <details className="w-full">
                    <summary className="cursor-pointer text-muted-foreground">
                      {t.liga && e.bookingId ? "Pagos del partido" : "Pagos de la inscripción"}
                    </summary>
                    <div className="mt-2 grid gap-2">
                      <PaymentsList payments={e.payments} role={role} />
                      {e.cancelled ? (
                        <p className="text-muted-foreground">
                          Partido cancelado: {t.liga ? "ya no se debe" : "la localía ya no se debe"}
                          .
                        </p>
                      ) : (
                        <PaymentForm
                          target={{ tournamentEntryId: e.id }}
                          remaining={e.fee - e.paid}
                          label={
                            !isTeams || (t.liga && !e.bookingId)
                              ? "Cobrar inscripción"
                              : t.liga
                                ? "Cobrar partido"
                                : "Cobrar localía"
                          }
                          players={isTeams ? teamSizeOf.get(e.teamId ?? "") : null}
                        />
                      )}
                      {!isTeams && (
                        <WaiveEntryButton
                          entryId={e.id}
                          tournamentId={t.id}
                          name={e.clients.length ? e.clients.map((c) => c.name).join(", ") : e.name}
                          remaining={e.fee - e.paid}
                          role={role}
                        />
                      )}
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
