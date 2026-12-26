"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { deleteClientAction } from "../actions";

export function DeleteClientButton({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="outline"
      className="text-destructive"
      disabled={pending}
      onClick={() => {
        if (!window.confirm(`¿Eliminar a ${name}?`)) return;
        start(async () => {
          const r = await deleteClientAction(id);
          if (!r.ok) return void toast.error(r.error);
          toast.success(
            r.data.archived ? "Cliente con historial: quedó inactivo." : "Cliente eliminado.",
          );
          router.push("/clientes");
          router.refresh();
        });
      }}
    >
      Eliminar
    </Button>
  );
}
