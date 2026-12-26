"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { changePasswordAction } from "./actions";

export function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="grid gap-4 rounded-xl border bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await changePasswordAction({ current, next });
          if (r.ok) {
            toast.success("Contraseña actualizada.");
            setCurrent("");
            setNext("");
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      <h2 className="font-semibold">Cambiar contraseña</h2>
      <div className="grid gap-2">
        <Label htmlFor="current">Contraseña actual</Label>
        <Input
          id="current"
          type="password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          required
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="next">Nueva contraseña (mínimo 8 caracteres)</Label>
        <Input
          id="next"
          type="password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          minLength={8}
          required
        />
      </div>
      <Button type="submit" disabled={pending}>
        Guardar
      </Button>
    </form>
  );
}
