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
import { titleCaseName } from "@/domain/web-import";
import { formatARS } from "@/lib/format";
import type { ActionResult } from "@/server/action";
import type { previewLigaImport } from "@/server/liga-import";
import { importLigaTeamsAction, previewLigaImportAction } from "../actions";

type Preview = Awaited<ReturnType<typeof previewLigaImport>>;
type Captain = Preview["captains"][number];
type Resolution = { clientId: string } | { create: true };

/**
 * Liga: trae los equipos de la edición elegida de la web del club y muestra una vista previa (nada
 * se carga todavía). Al confirmar, cada equipo queda en el torneo con su categoría, su capitán y su
 * inscripción como deuda del capitán. El capitán se cruza por nombre con un cliente: coincidencia
 * única, o cliente nuevo si no hay ninguna; con varias (o si la web no trae capitán) se elige a mano.
 */
export function LigaImportButton({ tournamentId }: { tournamentId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Sólo lo que el usuario cambió: el resto lo resuelve el servidor igual en la vista previa y al importar.
  const [res, setRes] = useState<Map<string, Resolution>>(new Map());
  const [loading, setLoading] = useState(false);
  // Número de la última vista previa pedida: las respuestas de pedidos viejos se ignoran.
  const seq = useRef(0);
  const payload = (m: Map<string, Resolution>) => [...m].map(([key, v]) => ({ key, ...v }));

  const request = async (editionId: string | undefined, choice: Map<string, Resolution>) => {
    const id = ++seq.current;
    setError(null);
    setLoading(true);
    let r: ActionResult<Preview>;
    try {
      r = await previewLigaImportAction({ tournamentId, editionId, resolutions: payload(choice) });
    } catch {
      if (id !== seq.current) return;
      setLoading(false);
      return void setError("No se pudo actualizar la vista previa. Probá de nuevo.");
    }
    if (id !== seq.current) return;
    setLoading(false);
    if (!r.ok) return void setError(r.error);
    setPreview(r.data);
  };
  const load = (editionId?: string) => {
    setPreview(null);
    setRes(new Map());
    void request(editionId, new Map());
  };
  const setOne = (key: string, v: Resolution) => {
    const next = new Map(res).set(key, v);
    setRes(next);
    void request(preview?.editionId, next);
  };

  const s = preview?.summary;
  const captains = preview?.captains ?? [];
  const captainByKey = new Map(captains.map((c) => [c.key, c]));
  const clientName = (id: string) => preview?.clients.find((c) => c.id === id)?.name ?? "";
  const captainText = (c: Captain | undefined) =>
    !c
      ? ""
      : c.clientId
        ? clientName(c.clientId)
        : c.create && c.name
          ? `${titleCaseName(c.name)} (cliente nuevo)`
          : "falta elegir";
  const toCreate = captains.filter((c) => c.create && !c.clientId && c.teams.length).length;

  const confirm = () => {
    if (!preview || loading || error) return;
    start(async () => {
      const r = await importLigaTeamsAction({
        tournamentId,
        editionId: preview.editionId,
        resolutions: payload(res),
      });
      if (!r.ok) return void toast.error(r.error);
      const d = r.data;
      toast.success(
        `${d.imported} equipos cargados con su inscripción` +
          (d.createdClients ? ` (${d.createdClients} clientes nuevos)` : "") +
          (d.withoutCaptain
            ? `; ${d.withoutCaptain} quedaron sin importar por falta de capitán`
            : "") +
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
        Importar equipos desde la web
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Importar equipos de la liga</DialogTitle>
            <p className="text-sm text-muted-foreground">
              Vista previa: no se carga ni se crea nada hasta confirmar.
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
          {preview && s && (
            <div className="grid gap-4">
              {preview.editions.length > 1 && (
                <div className="grid gap-1.5">
                  <Label htmlFor="li-edition">Edición</Label>
                  <Select
                    id="li-edition"
                    value={preview.editionId}
                    disabled={pending || loading}
                    onChange={(e) => load(e.target.value)}
                  >
                    {preview.editions.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              <p className="text-sm" aria-live="polite">
                <strong>{s.nuevos}</strong> equipos a cargar · <strong>{s.importados}</strong> ya
                importados · <strong>{toCreate}</strong> clientes a crear
                {s.sinCapitan ? (
                  <>
                    {" "}
                    · <strong>{s.sinCapitan}</strong> sin capitán
                  </>
                ) : null}
                {s.existentes ? <> · {s.existentes} ya cargados a mano</> : null}
              </p>
              {s.nuevos > 0 && (
                <p className="text-xs text-muted-foreground">
                  Cada equipo queda con su inscripción de {formatARS(preview.inscription)} como
                  deuda del capitán.
                </p>
              )}
              {preview.skipped > 0 && (
                <p className="text-xs text-muted-foreground">
                  {preview.skipped === 1
                    ? "1 fila de la web no se pudo leer."
                    : `${preview.skipped} filas de la web no se pudieron leer.`}
                </p>
              )}
              {captains.length > 0 && (
                <section className="grid gap-2" aria-label="Capitanes y clientes">
                  <h3 className="text-sm font-semibold">Capitanes y su cliente</h3>
                  <ul className="divide-y rounded-lg border">
                    {[...captains]
                      .sort(
                        (a, b) =>
                          Number(!!a.clientId || a.create) - Number(!!b.clientId || b.create),
                      )
                      .map((c) => (
                        <CaptainResolver
                          key={c.key}
                          captain={c}
                          text={captainText(c)}
                          clients={preview.clients}
                          onChange={(v) => setOne(c.key, v)}
                        />
                      ))}
                  </ul>
                </section>
              )}
              {[...byCategory.entries()].map(([cat, rows]) => (
                <section key={cat} className="rounded-lg border" aria-label={cat}>
                  <h3 className="border-b p-2 text-sm font-semibold">
                    {cat} ({rows.length})
                  </h3>
                  <ul className="divide-y">
                    {rows.map((r) => (
                      <li
                        key={r.externalId}
                        className="flex flex-wrap items-center justify-between gap-2 p-2 text-sm"
                      >
                        <span className={r.status === "NUEVO" ? "" : "text-muted-foreground"}>
                          {r.name}
                          {r.status === "NUEVO" && (
                            <span className="text-muted-foreground">
                              {" "}
                              · capitán {captainText(captainByKey.get(r.captainKey))}
                            </span>
                          )}
                        </span>
                        {r.status !== "NUEVO" && (
                          <Badge variant="secondary">
                            {r.status === "IMPORTADO"
                              ? "ya importado"
                              : r.status === "EXISTE"
                                ? "ya cargado"
                                : "sin capitán"}
                          </Badge>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {preview.rows.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  La web no tiene equipos en esta edición.
                </p>
              )}
              {s.sinCapitan > 0 && (
                <p className="text-xs text-muted-foreground">
                  Los equipos sin capitán no se cargan: elegí el capitán arriba o importalos más
                  adelante (lo ya importado no se repite).
                </p>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                  Cancelar
                </Button>
                <Button
                  type="button"
                  disabled={pending || loading || !!error || s.nuevos === 0}
                  onClick={confirm}
                >
                  {s.nuevos === 0 ? "Nada para importar" : `Importar ${s.nuevos} equipos`}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function CaptainResolver({
  captain: c,
  text,
  clients,
  onChange,
}: {
  captain: Captain;
  text: string;
  clients: Preview["clients"];
  onChange: (v: Resolution) => void;
}) {
  const [changing, setChanging] = useState(false);
  const resolved = !!c.clientId || c.create;
  const editing = !resolved || changing;
  const pick = (v: Resolution) => {
    onChange(v);
    setChanging(false);
  };
  return (
    <li className="grid gap-2 p-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">
          {c.name ?? "Sin capitán en la web"}
          <span className="font-normal text-muted-foreground"> · {c.teams.join(", ")}</span>
        </p>
        {resolved && !changing && (
          <span className="flex items-center gap-2">
            <Badge variant={c.clientId ? "secondary" : "default"}>{text}</Badge>
            <Button type="button" size="sm" variant="ghost" onClick={() => setChanging(true)}>
              Cambiar
            </Button>
          </span>
        )}
      </div>
      {editing && (
        <div className="grid gap-2">
          <p className="text-xs text-muted-foreground">
            {!c.name
              ? "La web no trae el capitán de este equipo: elegí un cliente."
              : c.matches.length > 1
                ? "Hay varios clientes con ese nombre: elegí cuál es."
                : "Elegí un cliente existente o creá uno nuevo."}
          </p>
          {c.matches.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {c.matches.map((m) => (
                <Button
                  key={m.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => pick({ clientId: m.id })}
                >
                  {m.name}
                </Button>
              ))}
            </div>
          )}
          <PlayerPicker
            id={`li-${c.key}`}
            label="Cliente existente"
            players={clients}
            value=""
            onChange={(id) => {
              if (id) pick({ clientId: id });
            }}
          />
          <div className="flex flex-wrap gap-2">
            {c.name && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => pick({ create: true })}
              >
                Crear cliente nuevo «{titleCaseName(c.name)}»
              </Button>
            )}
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
