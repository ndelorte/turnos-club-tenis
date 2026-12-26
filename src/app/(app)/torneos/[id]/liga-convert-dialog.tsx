"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { formatDateShort, minToHHmm } from "@/domain/time";
import { formatARS } from "@/lib/format";
import type { previewLigaConversion } from "@/server/liga-convert";
import { convertMatchesToLigaAction, previewLigaConversionAction } from "../actions";

type Preview = Awaited<ReturnType<typeof previewLigaConversion>>;
type Choice = { on: boolean; homeId: string; awayId: string };

/**
 * Liga: pasa a esta liga los partidos de hoy en adelante que ya estaban cargados en otros torneos
 * por equipos. Para cada uno se eligen los dos equipos de la liga que lo juegan (vienen sugeridos
 * por nombre); al confirmar, el partido lo pagan los dos equipos y no queda localía ni club rival.
 */
export function LigaConvertButton({ tournamentId }: { tournamentId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<Map<string, Choice>>(new Map());

  const load = () => {
    setPreview(null);
    setError(null);
    start(async () => {
      const r = await previewLigaConversionAction(tournamentId);
      if (!r.ok) return void setError(r.error);
      setPreview(r.data);
      setChoice(
        new Map(
          r.data.matches.map((m) => [
            m.bookingId,
            { on: !!m.homeId && !!m.awayId, homeId: m.homeId ?? "", awayId: m.awayId ?? "" },
          ]),
        ),
      );
    });
  };
  const set = (id: string, patch: Partial<Choice>) => {
    const cur = choice.get(id)!;
    const next = { ...cur, ...patch };
    // Al completar los dos equipos el partido queda tildado.
    if (("homeId" in patch || "awayId" in patch) && next.homeId && next.awayId) next.on = true;
    setChoice(new Map(choice).set(id, next));
  };
  const ready = (c: Choice) => c.on && !!c.homeId && !!c.awayId && c.homeId !== c.awayId;
  const selected = [...choice].filter(([, c]) => ready(c));

  const confirm = () =>
    start(async () => {
      const r = await convertMatchesToLigaAction({
        tournamentId,
        matches: selected.map(([bookingId, c]) => ({
          bookingId,
          homeTeamId: c.homeId,
          awayTeamId: c.awayId,
        })),
      });
      if (!r.ok) return void toast.error(r.error);
      toast.success(`${r.data.converted} partidos pasados a la liga.`);
      setOpen(false);
      router.refresh();
    });

  const teamOptions = (exclude: string) =>
    (preview?.teams ?? [])
      .filter((t) => t.id !== exclude)
      .map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
          {t.category ? ` · ${t.category}` : ""}
        </option>
      ));

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="w-fit"
        onClick={() => {
          setOpen(true);
          load();
        }}
      >
        Pasar partidos de otros torneos por equipos
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Pasar partidos a la liga</DialogTitle>
            <p className="text-sm text-muted-foreground">
              Partidos de hoy en adelante cargados en otros torneos por equipos. No cambia nada
              hasta confirmar.
            </p>
          </DialogHeader>
          {error && (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}
          {!preview && !error && (
            <p className="text-sm text-muted-foreground">Buscando partidos…</p>
          )}
          {preview && (
            <div className="grid gap-4">
              {preview.matches.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No hay partidos de otros torneos por equipos de hoy en adelante.
                </p>
              ) : preview.teams.length < 2 ? (
                <p className="text-sm text-muted-foreground">
                  Primero cargá los equipos de la liga (a mano o desde la web).
                </p>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">
                    Cada equipo pasa a deber {formatARS(preview.fee)} por partido (ya no hay localía
                    ni club rival). La localía que ya estaba cargada queda como el partido del
                    equipo 1, con lo que ya tenga pago.
                  </p>
                  <ul className="divide-y rounded-lg border">
                    {preview.matches.map((m) => {
                      const c = choice.get(m.bookingId)!;
                      return (
                        <li key={m.bookingId} className="grid gap-2 p-2 text-sm">
                          <label className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={c.on}
                              onChange={(e) => set(m.bookingId, { on: e.target.checked })}
                            />
                            <span>
                              <span className="font-medium">
                                {formatDateShort(m.date)} · {minToHHmm(m.startMin)}–
                                {minToHHmm(m.endMin)}
                              </span>{" "}
                              · {m.courts.join(", ")}
                              <span className="block text-muted-foreground">
                                {m.tournamentName}
                                {m.category ? ` · ${m.category}` : ""} ·{" "}
                                {m.teamName ?? "sin equipo"}
                                {m.rival ? ` · ${m.rival}` : ""}
                              </span>
                            </span>
                          </label>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <Select
                              aria-label="Equipo 1"
                              value={c.homeId}
                              onChange={(e) => set(m.bookingId, { homeId: e.target.value })}
                            >
                              <option value="">Equipo 1: elegilo</option>
                              {teamOptions(c.awayId)}
                            </Select>
                            <Select
                              aria-label="Equipo 2"
                              value={c.awayId}
                              onChange={(e) => set(m.bookingId, { awayId: e.target.value })}
                            >
                              <option value="">Equipo 2: elegilo</option>
                              {teamOptions(c.homeId)}
                            </Select>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                  Cancelar
                </Button>
                <Button type="button" disabled={pending || selected.length === 0} onClick={confirm}>
                  {selected.length === 0 ? "Nada para pasar" : `Pasar ${selected.length} partidos`}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
