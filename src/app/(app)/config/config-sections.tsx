"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { WEEKDAY_NAMES, minToHHmm } from "@/domain/time";
import {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  ROLE_LABELS,
  TRAINING_PLANS,
  type Role,
} from "@/domain/types";
import {
  createUserAction,
  resetPasswordAction,
  saveCourtAction,
  saveHoursAction,
  saveSettingsAction,
  updateUserAction,
} from "./actions";

function useSave() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const save = (
    fn: () => Promise<{ ok: boolean; error?: string }>,
    okMsg: string,
    after?: () => void,
  ) =>
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(okMsg);
        after?.();
        router.refresh();
      } else toast.error(r.error);
    });
  return { pending, save };
}

// ------------------------------------------------------------------ canchas

export interface CourtRow {
  id: string;
  number: number;
  name: string;
  active: boolean;
}

export function CourtsSection({ courts }: { courts: CourtRow[] }) {
  const { pending, save } = useSave();
  const [newName, setNewName] = useState("");
  return (
    <div className="grid gap-4">
      <ul className="divide-y rounded-lg border bg-card">
        {courts.map((c) => (
          <CourtRowEditor key={c.id} court={c} />
        ))}
      </ul>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save(
            () => saveCourtAction({ name: newName, active: true }),
            "Cancha creada.",
            () => setNewName(""),
          );
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="new-court">Nueva cancha</Label>
          <Input
            id="new-court"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            required
          />
        </div>
        <Button type="submit" disabled={pending}>
          Agregar
        </Button>
      </form>
    </div>
  );
}

function CourtRowEditor({ court }: { court: CourtRow }) {
  const { pending, save } = useSave();
  const [name, setName] = useState(court.name);
  return (
    <li className="flex flex-wrap items-center gap-2 p-3">
      <span className="w-8 text-sm text-muted-foreground">#{court.number}</span>
      <Input
        aria-label={`Nombre cancha ${court.number}`}
        className="max-w-xs"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={pending || name === court.name}
        onClick={() =>
          save(
            () => saveCourtAction({ id: court.id, name, active: court.active }),
            "Cancha renombrada.",
          )
        }
      >
        Guardar nombre
      </Button>
      <Button
        size="sm"
        variant={court.active ? "ghost" : "secondary"}
        disabled={pending}
        onClick={() => {
          if (
            court.active &&
            !window.confirm(
              "¿Desactivar la cancha? Dejará de aparecer en la grilla para nuevos turnos.",
            )
          )
            return;
          save(
            async () => {
              const r = await saveCourtAction({
                id: court.id,
                name: court.name,
                active: !court.active,
              });
              if (r.ok && r.data.futureBookings > 0)
                toast.warning(
                  `La cancha tiene ${r.data.futureBookings} turnos futuros confirmados: siguen vigentes.`,
                );
              return r;
            },
            court.active ? "Cancha desactivada." : "Cancha activada.",
          );
        }}
      >
        {court.active ? "Desactivar" : "Activar"}
      </Button>
      {!court.active && <Badge variant="secondary">Inactiva</Badge>}
    </li>
  );
}

// ------------------------------------------------------------------ horarios

export interface HoursRow {
  weekday: number;
  openMin: number;
  closeMin: number;
  closed: boolean;
}

const OPEN_OPTS = Array.from({ length: 48 }, (_, i) => i * 30);
const CLOSE_OPTS = Array.from({ length: 48 }, (_, i) => (i + 1) * 30);

export function HoursSection({ hours }: { hours: HoursRow[] }) {
  const { pending, save } = useSave();
  const [rows, setRows] = useState(hours);
  const set = (wd: number, patch: Partial<HoursRow>) =>
    setRows(rows.map((r) => (r.weekday === wd ? { ...r, ...patch } : r)));
  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">
        Horario de atención por día de la semana. Cambiarlo no mueve turnos ya creados.
      </p>
      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full min-w-[480px] text-sm">
          <tbody>
            {[1, 2, 3, 4, 5, 6, 0].map((wd) => {
              const r = rows.find((x) => x.weekday === wd)!;
              return (
                <tr key={wd} className="border-b last:border-0">
                  <td className="p-2 font-medium">{WEEKDAY_NAMES[wd]}</td>
                  <td className="p-2">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-4"
                        checked={r.closed}
                        onChange={(e) => set(wd, { closed: e.target.checked })}
                      />
                      Cerrado
                    </label>
                  </td>
                  <td className="p-2">
                    <Select
                      aria-label={`Apertura ${WEEKDAY_NAMES[wd]}`}
                      disabled={r.closed}
                      value={r.openMin}
                      onChange={(e) => set(wd, { openMin: Number(e.target.value) })}
                    >
                      {OPEN_OPTS.map((m) => (
                        <option key={m} value={m}>
                          {minToHHmm(m)}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="p-2">
                    <Select
                      aria-label={`Cierre ${WEEKDAY_NAMES[wd]}`}
                      disabled={r.closed}
                      value={r.closeMin}
                      onChange={(e) => set(wd, { closeMin: Number(e.target.value) })}
                    >
                      {CLOSE_OPTS.map((m) => (
                        <option key={m} value={m}>
                          {minToHHmm(m)}
                        </option>
                      ))}
                    </Select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Button
        className="w-fit"
        disabled={pending}
        onClick={() => save(() => saveHoursAction(rows), "Horarios guardados.")}
      >
        Guardar horarios
      </Button>
    </div>
  );
}

// ------------------------------------------------------------------ usuarios

export interface UserRow {
  id: string;
  username: string;
  name: string;
  role: string;
  active: boolean;
  mustChangePassword: boolean;
}

export function UsersSection({
  users,
  currentUserId,
}: {
  users: UserRow[];
  currentUserId: string;
}) {
  const { pending, save } = useSave();
  const [f, setF] = useState({ username: "", name: "", password: "", role: "RECEPCION" });
  const [resetting, setResetting] = useState<{ id: string; username: string } | null>(null);
  return (
    <div className="grid gap-4">
      <ResetPasswordDialog
        user={resetting}
        pending={pending}
        onClose={() => setResetting(null)}
        onSubmit={(pw) =>
          save(
            () => resetPasswordAction(resetting!.id, pw),
            "Contraseña restablecida.",
            () => setResetting(null),
          )
        }
      />
      <ul className="divide-y rounded-lg border bg-card">
        {users.map((u) => (
          <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <div>
              <p className="font-medium">
                {u.name} <span className="font-normal text-muted-foreground">({u.username})</span>{" "}
                <Badge variant={u.role === "ADMIN" ? "default" : "secondary"}>
                  {ROLE_LABELS[u.role as Role]}
                </Badge>{" "}
                {!u.active && <Badge variant="danger">Inactivo</Badge>}{" "}
                {u.mustChangePassword && <Badge variant="warning">Contraseña inicial</Badge>}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => setResetting({ id: u.id, username: u.username })}
              >
                Restablecer contraseña
              </Button>
              {u.id !== currentUserId && (
                <Button
                  size="sm"
                  variant={u.active ? "ghost" : "secondary"}
                  disabled={pending}
                  onClick={() =>
                    save(
                      () => updateUserAction({ id: u.id, active: !u.active }),
                      u.active ? "Usuario desactivado." : "Usuario activado.",
                    )
                  }
                >
                  {u.active ? "Desactivar" : "Activar"}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <form
        className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save(
            () => createUserAction(f),
            "Usuario creado.",
            () => setF({ username: "", name: "", password: "", role: "RECEPCION" }),
          );
        }}
      >
        <h3 className="font-semibold sm:col-span-2">Nuevo usuario</h3>
        <div className="grid gap-1.5">
          <Label htmlFor="u-username">Usuario</Label>
          <Input
            id="u-username"
            value={f.username}
            onChange={(e) => setF({ ...f, username: e.target.value })}
            required
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="u-name">Nombre</Label>
          <Input
            id="u-name"
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
            required
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="u-pass">Contraseña inicial (mínimo 8)</Label>
          <Input
            id="u-pass"
            type="password"
            value={f.password}
            onChange={(e) => setF({ ...f, password: e.target.value })}
            required
            minLength={8}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="u-role">Rol</Label>
          <Select id="u-role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
            <option value="RECEPCION">Recepción</option>
            <option value="COORD_TORNEOS">Coordinadora de torneos</option>
            <option value="ADMIN">Administrador</option>
          </Select>
        </div>
        <Button type="submit" className="w-fit" disabled={pending}>
          Crear usuario
        </Button>
      </form>
    </div>
  );
}

// -------------------------------------------------------- plantillas y club

export function TemplatesSection({ settings }: { settings: Record<string, string> }) {
  const { pending, save } = useSave();
  const [conf, setConf] = useState(settings.wa_confirmacion);
  const [rec, setRec] = useState(settings.wa_recordatorio);
  const [deuda, setDeuda] = useState(settings.wa_deuda);
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save(
          () =>
            saveSettingsAction({ wa_confirmacion: conf, wa_recordatorio: rec, wa_deuda: deuda }),
          "Plantillas guardadas.",
        );
      }}
    >
      <p className="text-sm text-muted-foreground">
        Variables disponibles: <code>{"{cliente}"}</code> <code>{"{fecha}"}</code>{" "}
        <code>{"{hora}"}</code> <code>{"{cancha}"}</code> <code>{"{tipo}"}</code>{" "}
        <code>{"{precio}"}</code> <code>{"{monto}"}</code> (deuda)
      </p>
      <div className="grid gap-1.5">
        <Label htmlFor="wa-conf">Confirmación</Label>
        <Textarea id="wa-conf" rows={4} value={conf} onChange={(e) => setConf(e.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="wa-rec">Recordatorio</Label>
        <Textarea id="wa-rec" rows={4} value={rec} onChange={(e) => setRec(e.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="wa-deuda">Recordatorio de deuda</Label>
        <Textarea id="wa-deuda" rows={3} value={deuda} onChange={(e) => setDeuda(e.target.value)} />
      </div>
      <Button type="submit" className="w-fit" disabled={pending}>
        Guardar plantillas
      </Button>
    </form>
  );
}

export function ClubSection({ settings }: { settings: Record<string, string> }) {
  const { pending, save } = useSave();
  const [name, setName] = useState(settings.club_name);
  return (
    <form
      className="grid max-w-md gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save(() => saveSettingsAction({ club_name: name }), "Datos guardados.");
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="club-name">Nombre del club</Label>
        <Input id="club-name" value={name} onChange={(e) => setName(e.target.value)} required />
      </div>
      <Button type="submit" className="w-fit" disabled={pending}>
        Guardar
      </Button>
    </form>
  );
}

// ------------------------------------------------------------ cobros (medios y cuota)

export function PaymentsSection({ settings }: { settings: Record<string, string> }) {
  const { pending, save } = useSave();
  const [methods, setMethods] = useState<string[]>(settings.payment_methods_enabled.split(","));
  const [fee, setFee] = useState(settings.precio_entrenamiento_mensual_default);
  const [plans, setPlans] = useState<Record<string, string>>(
    Object.fromEntries(TRAINING_PLANS.map((p) => [p.setting, settings[p.setting] ?? "0"])),
  );
  const toggle = (m: string) =>
    setMethods(methods.includes(m) ? methods.filter((x) => x !== m) : [...methods, m]);
  return (
    <form
      className="grid max-w-md gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!methods.length) return void toast.error("Elegí al menos un medio de pago.");
        save(
          () =>
            saveSettingsAction({
              payment_methods_enabled: PAYMENT_METHODS.filter((m) => methods.includes(m)).join(","),
              precio_entrenamiento_mensual_default: fee,
              ...plans,
            }),
          "Cobros guardados.",
        );
      }}
    >
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Medios de pago habilitados</legend>
        {PAYMENT_METHODS.map((m) => (
          <label key={m} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={methods.includes(m)}
              onChange={() => toggle(m)}
            />
            {PAYMENT_METHOD_LABELS[m]}
          </label>
        ))}
        <p className="text-xs text-muted-foreground">
          Sólo afecta a cobros y ventas nuevos: lo ya registrado con un medio deshabilitado sigue
          siendo válido.
        </p>
      </fieldset>
      <div className="grid gap-1.5">
        <Label htmlFor="fee-default">Cuota mensual de entrenamiento por alumno (sugerida)</Label>
        <Input
          id="fee-default"
          inputMode="numeric"
          value={fee}
          onChange={(e) => setFee(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Se usa cuando la serie no elige un plan. Un administrador puede cambiarla en cada serie.
        </p>
      </div>
      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-medium">
          Planes de entrenamiento (cuota mensual por alumno)
        </legend>
        {TRAINING_PLANS.map((p) => (
          <div key={p.key} className="grid gap-1.5">
            <Label htmlFor={`plan-${p.key}`}>{p.label}</Label>
            <Input
              id={`plan-${p.key}`}
              inputMode="numeric"
              value={plans[p.setting]}
              onChange={(e) => setPlans({ ...plans, [p.setting]: e.target.value })}
            />
          </div>
        ))}
        <p className="text-xs text-muted-foreground">
          Al crear una serie de entrenamiento se elige el plan y se propone esta cuota.
        </p>
      </fieldset>
      <Button type="submit" className="w-fit" disabled={pending}>
        Guardar
      </Button>
    </form>
  );
}

const MIN_PASSWORD = 8;

/** Restablecer la contraseña de otro usuario: oculta, repetida y validada antes de enviar. */
function ResetPasswordDialog({
  user,
  pending,
  onClose,
  onSubmit,
}: {
  user: { id: string; username: string } | null;
  pending: boolean;
  onClose: () => void;
  onSubmit: (password: string) => void;
}) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [tried, setTried] = useState(false);
  const [seenId, setSeenId] = useState(user?.id);
  if (seenId !== user?.id) {
    setSeenId(user?.id);
    setPw("");
    setPw2("");
    setTried(false);
  }
  const error =
    pw.length < MIN_PASSWORD
      ? `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`
      : pw !== pw2
        ? "Las dos contraseñas no coinciden."
        : null;
  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Restablecer contraseña de {user?.username}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (!error) onSubmit(pw);
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="reset-pw">Nueva contraseña (mínimo {MIN_PASSWORD} caracteres)</Label>
            <Input
              id="reset-pw"
              type="password"
              autoComplete="new-password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              aria-invalid={tried && pw.length < MIN_PASSWORD}
              aria-describedby={tried && error ? "reset-pw-error" : undefined}
              autoFocus
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="reset-pw2">Repetila</Label>
            <Input
              id="reset-pw2"
              type="password"
              autoComplete="new-password"
              value={pw2}
              onChange={(e) => setPw2(e.target.value)}
              aria-invalid={tried && pw.length >= MIN_PASSWORD && pw !== pw2}
              aria-describedby={tried && error ? "reset-pw-error" : undefined}
            />
          </div>
          {tried && error && (
            <p id="reset-pw-error" className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            Al entrar, el usuario va a tener que cambiarla.
          </p>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={pending}>
              Restablecer contraseña
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
