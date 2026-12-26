"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { saveClientAction } from "./actions";

interface Values {
  id?: string;
  name: string;
  phone: string | null;
  isMember: boolean;
  notes: string | null;
  active?: boolean;
}

export function NewClientButton() {
  return (
    <ClientDialog
      initial={{ name: "", phone: "", isMember: false, notes: "" }}
      trigger={
        <Button>
          <Plus /> Nuevo cliente
        </Button>
      }
      title="Nuevo cliente"
    />
  );
}

export function ClientDialog({
  initial,
  trigger,
  title,
}: {
  initial: Values;
  trigger: React.ReactNode;
  title: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [v, setV] = useState(initial);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await saveClientAction({ ...v });
              if (r.ok) {
                toast.success("Cliente guardado.");
                setOpen(false);
                router.refresh();
                if (!initial.id) router.push(`/clientes/${r.data.id}`);
              } else toast.error(r.error);
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="cl-name">Nombre</Label>
            <Input
              id="cl-name"
              value={v.name}
              onChange={(e) => setV({ ...v, name: e.target.value })}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cl-phone">Teléfono</Label>
            <Input
              id="cl-phone"
              inputMode="tel"
              value={v.phone ?? ""}
              onChange={(e) => setV({ ...v, phone: e.target.value })}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={v.isMember}
              onChange={(e) => setV({ ...v, isMember: e.target.checked })}
            />
            Es socio
          </label>
          {initial.id && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={v.active ?? true}
                onChange={(e) => setV({ ...v, active: e.target.checked })}
              />
              Activo
            </label>
          )}
          <div className="grid gap-2">
            <Label htmlFor="cl-notes">Notas</Label>
            <Textarea
              id="cl-notes"
              value={v.notes ?? ""}
              onChange={(e) => setV({ ...v, notes: e.target.value })}
            />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={pending}>
              Guardar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
