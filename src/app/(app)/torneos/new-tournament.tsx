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
import { todayInClub } from "@/domain/time";
import { createTournamentAction } from "./actions";
import { useTournamentForm } from "./tournament-form";

export function NewTournament() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> Nuevo torneo
        </Button>
      </DialogTrigger>
      <DialogContent>{open && <Form onDone={() => setOpen(false)} />}</DialogContent>
    </Dialog>
  );
}

function Form({ onDone }: { onDone: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const today = todayInClub();
  const { fields, payload, master, liga } = useTournamentForm({
    name: "",
    startDate: today,
    endDate: today,
    master: false,
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await createTournamentAction(payload());
          if (r.ok) {
            toast.success("Torneo creado.");
            router.push(`/torneos/${r.data.id}`);
            onDone();
          } else toast.error(r.error);
        });
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {liga
            ? "Nueva liga por equipos"
            : master
              ? "Nuevo torneo Master"
              : "Nuevo torneo mensual"}
        </DialogTitle>
      </DialogHeader>
      {fields}
      <DialogFooter>
        <Button type="submit" disabled={pending}>
          Crear torneo
        </Button>
      </DialogFooter>
    </form>
  );
}
