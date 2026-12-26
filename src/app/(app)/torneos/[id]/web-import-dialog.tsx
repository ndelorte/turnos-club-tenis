"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { PlayerPicker } from "@/components/player-picker";
import { clientsToCreate, titleCaseName } from "@/domain/web-import";
import { MODALITY_LABELS, type TournamentModality } from "@/domain/types";
import { formatARS } from "@/lib/format";
import type { ActionResult } from "@/server/action";
import type { previewWebImport } from "@/server/web-import";
import { importWebAction, previewWebImportAction } from "../actions";

type Preview = Awaited<ReturnType<typeof previewWebImport>>;
type Resolution = { clientId: string } | { create: true };

/**
 * Torneo Master: trae los inscriptos del Final Master de la web del club, muestra una vista previa
 * (nada se anota ni se crea todavía) y, al confirmar, los inscribe con el precio Master. Cada jugador
 * de la web se cruza con un cliente: coincidencia única preseleccionada; si no, se elige uno o se crea.
 */
export function WebImportButton({ tournamentId }: { tournamentId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [res, setRes] = useState<Map<string, Resolution>>(new Map());
  const [loading, setLoading] = useState(false);
  // Número de la última vista previa pedida: las respuestas de pedidos viejos se ignoran.
  const seq = useRef(0);
  // Jugadores cuya sugerencia ya se aplicó (o que ya se resolvieron): no se les vuelve a sugerir.
  const seen = useRef(new Set<string>());

  const payload = (m: Map<string, Resolution>) => [...m].map(([key, v]) => ({ key, ...v }));

  /**
   * Pide la vista previa con las elecciones `choice`. Lista, contadores y precios salen del mismo plan
   * que aplicará la confirmación. Sugerencias nuevas sólo para jugadores que aparecen por primera vez.
   */
  const request = async (editionId: string | undefined, choice: Map<string, Resolution>) => {
    const id = ++seq.current;
    setError(null);
    setLoading(true);
    let r: ActionResult<Preview>;
    try {
      r = await previewWebImportAction({
        tournamentId,
        editionId,
        resolutions: payload(choice),
      });
    } catch {
      // Sin red o la action cambió por un deploy: no dejar el diálogo trabado en «Actualizando…».
      if (id !== seq.current) return;
      setLoading(false);
      return void setError("No se pudo actualizar la vista previa. Probá de nuevo.");
    }
    if (id !== seq.current) return;
    setLoading(false);
    if (!r.ok) return void setError(r.error);
    const next = new Map(choice);
    for (const p of r.data.players) {
      if (seen.current.has(p.key)) continue;
      seen.current.add(p.key);
      if (p.suggestedClientId && !next.has(p.key))
        next.set(p.key, { clientId: p.suggestedClientId });
    }
    // Las sugerencias son lo mismo que el servidor ya aplicó por su cuenta: el plan no cambia.
    setPreview(r.data);
    setRes(next);
  };

  const load = (editionId?: string) => {
    setPreview(null);
    setRes(new Map());
    seen.current = new Set();
    void request(editionId, new Map());
  };

  const setOne = (key: string, v: Resolution) => {
    const next = new Map(res);
    next.set(key, v);
    seen.current.add(key);
    setRes(next);
    void request(preview?.editionId, next);
  };

  const players = preview?.players ?? [];
  const unresolved = players.filter((p) => !res.has(p.key));
  // Mismo criterio que el servidor: un cliente nuevo por jugador de la web marcado para crear.
  const toCreate = clientsToCreate(
    players.map((p) => p.key),
    (k) => "create" in (res.get(k) ?? {}),
  );
  const nuevas = preview?.summary.nuevas ?? 0;
  const skippedTotal = preview
    ? preview.skipped.editions + preview.skipped.categories + preview.skipped.participants
    : 0;
  const clientName = (id: string) => preview?.clients.find((c) => c.id === id)?.name ?? "";

  const confirm = () => {
    if (!preview || loading || error) return;
    start(async () => {
      const r = await importWebAction({
        tournamentId,
        editionId: preview.editionId,
        // Las mismas elecciones con las que se calculó la vista previa.
        resolutions: payload(res),
      });
      if (!r.ok) return void toast.error(r.error);
      const d = r.data;
      toast.success(
        `Importadas ${d.imported} inscripciones` +
          (d.createdClients ? ` (${d.createdClients} clientes nuevos)` : "") +
          (d.alreadyImported ? `; ${d.alreadyImported} ya estaban importadas` : "") +
          ".",
      );
      setOpen(false);
      router.refresh();
    });
  };

  const byCategory = new Map<string, Preview["rows"]>();
  for (const r of preview?.rows ?? [])
    byCategory.set(r.category, [...(byCategory.get(r.category) ?? []), r]);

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
        Importar desde la web
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Importar inscriptos del Final Master</DialogTitle>
            <p className="text-sm text-muted-foreground">
              Vista previa: no se anota ni se crea nada hasta confirmar.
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
          {loading && preview && (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              Actualizando la vista previa…
            </p>
          )}
          {!preview && !error && (
            <p className="text-sm text-muted-foreground">Leyendo la web del club…</p>
          )}

          {preview && (
            <div className="grid gap-4">
              {preview.editions.length > 1 && (
                <div className="grid gap-1.5">
                  <Label htmlFor="wi-edition">Edición</Label>
                  <Select
                    id="wi-edition"
                    value={preview.editionId}
                    disabled={pending || loading}
                    onChange={(e) => load(e.target.value)}
                  >
                    {preview.editions.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                        {e.year ? ` ${e.year}` : ""}
                      </option>
                    ))}
                  </Select>
                </div>
              )}

              <p className="text-sm" aria-live="polite">
                <strong>{nuevas}</strong> a importar · <strong>{preview.summary.importadas}</strong>{" "}
                ya importados · <strong>{toCreate}</strong> clientes a crear ·{" "}
                <strong>{unresolved.length}</strong> a resolver
                {preview.summary.duplicadas ? (
                  <> · {preview.summary.duplicadas} ya anotados</>
                ) : null}
                {preview.summary.incompletas ? (
                  <> · {preview.summary.incompletas} incompletos</>
                ) : null}
              </p>

              {skippedTotal > 0 && (
                <p className="text-xs text-muted-foreground">
                  {skippedTotal === 1
                    ? "1 fila de la web no se pudo leer."
                    : `${skippedTotal} filas de la web no se pudieron leer.`}
                </p>
              )}

              {players.length > 0 && (
                <section className="grid gap-2" aria-label="Jugadores y clientes">
                  <h3 className="text-sm font-semibold">Jugadores de la web y su cliente</h3>
                  <ul className="divide-y rounded-lg border">
                    {[...players]
                      .sort((a, b) => Number(res.has(a.key)) - Number(res.has(b.key)))
                      .map((p) => (
                        <PlayerResolver
                          key={p.key}
                          player={p}
                          value={res.get(p.key) ?? null}
                          clients={preview.clients}
                          clientName={clientName}
                          onChange={(v) => setOne(p.key, v)}
                        />
                      ))}
                  </ul>
                </section>
              )}

              {[...byCategory.entries()].map(([cat, rows]) => (
                <section key={cat} className="rounded-lg border" aria-label={cat}>
                  <h3 className="border-b p-2 text-sm font-semibold">
                    {cat} ({rows.length}){" "}
                    <span className="font-normal text-muted-foreground">
                      · {MODALITY_LABELS[rows[0].modality as TournamentModality]}
                    </span>
                  </h3>
                  <ul className="divide-y">
                    {rows.map((r) => (
                      <li
                        key={r.participantId}
                        className="flex flex-wrap items-center justify-between gap-2 p-2 text-sm"
                      >
                        <span className={r.status === "NUEVA" ? "" : "text-muted-foreground"}>
                          {r.players.map((p) => p.name).join(" / ") || "(sin jugadores)"}
                        </span>
                        <span className="flex items-center gap-2">
                          {r.status === "NUEVA" ? (
                            <span className="text-xs text-muted-foreground">
                              {r.players[0].discountPct
                                ? `${r.players[0].discountPct}% off · `
                                : ""}
                              {formatARS(r.players[0].fee)}
                              {r.players.length > 1 ? " c/u" : ""}
                            </span>
                          ) : (
                            <Badge variant="secondary">
                              {r.status === "IMPORTADA"
                                ? "ya importado"
                                : r.status === "DUPLICADA"
                                  ? "ya anotado"
                                  : "incompleto"}
                            </Badge>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {preview.rows.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  La web no tiene inscriptos en esta edición.
                </p>
              )}
              {nuevas > 0 && (
                <p className="text-xs text-muted-foreground">
                  El precio final se calcula al confirmar (la segunda single en adelante lleva
                  descuento).
                </p>
              )}

              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                  Cancelar
                </Button>
                <Button
                  type="button"
                  disabled={pending || loading || !!error || nuevas === 0 || unresolved.length > 0}
                  onClick={confirm}
                >
                  {unresolved.length > 0
                    ? `Faltan ${unresolved.length} por resolver`
                    : nuevas === 0
                      ? "Nada para importar"
                      : `Importar ${nuevas}`}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function PlayerResolver({
  player,
  value,
  clients,
  clientName,
  onChange,
}: {
  player: Preview["players"][number];
  value: Resolution | null;
  clients: Preview["clients"];
  clientName: (id: string) => string;
  onChange: (v: Resolution) => void;
}) {
  const [changing, setChanging] = useState(false);
  const editing = !value || changing;
  return (
    <li className="grid gap-2 p-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">
          {player.name}
          <span className="font-normal text-muted-foreground">
            {" "}
            · {player.categories.join(", ")}
          </span>
        </p>
        {player.homonym && (
          <Badge variant="secondary" title="Hay otro jugador con el mismo nombre en la web">
            homónimo
          </Badge>
        )}
        {value && !changing && (
          <span className="flex items-center gap-2">
            {"clientId" in value ? (
              <Badge variant="secondary">Cliente: {clientName(value.clientId)}</Badge>
            ) : (
              <Badge>Cliente nuevo: {titleCaseName(player.name)}</Badge>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={() => setChanging(true)}>
              Cambiar
            </Button>
          </span>
        )}
      </div>
      {editing && (
        <div className="grid gap-2">
          {player.homonym && (
            <p className="text-xs text-muted-foreground">
              Hay otro jugador con el mismo nombre en la web: se tratan como personas distintas y no
              se sugiere ningún cliente (si creás cliente, se crea uno por cada uno).
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {player.matches.length > 1
              ? "Hay varios clientes con ese nombre: elegí cuál es."
              : "Sin cliente que coincida: elegí uno existente o creá uno nuevo."}
          </p>
          {player.matches.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {player.matches.map((m) => (
                <Button
                  key={m.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onChange({ clientId: m.id });
                    setChanging(false);
                  }}
                >
                  {m.name}
                </Button>
              ))}
            </div>
          )}
          <PlayerPicker
            id={`wi-${player.key}`}
            label="Cliente existente"
            players={clients}
            value=""
            onChange={(id) => {
              if (!id) return;
              onChange({ clientId: id });
              setChanging(false);
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                onChange({ create: true });
                setChanging(false);
              }}
            >
              Crear cliente nuevo «{titleCaseName(player.name)}»
            </Button>
            {changing && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setChanging(false)}>
                Dejar como estaba
              </Button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
