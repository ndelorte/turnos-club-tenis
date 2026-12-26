"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { canManageTournaments, type Role } from "@/domain/types";
import { formatARS } from "@/lib/format";
import { waiveEntryFeeAction } from "@/app/(app)/torneos/actions";

/**
 * «Bonificar»: regala lo que falta de una inscripción (queda cobrada a $0). Sólo ADMIN y la
 * coordinadora de torneos; el servidor vuelve a chequear el rol.
 */
export function WaiveEntryButton({
  entryId,
  tournamentId,
  name,
  remaining,
  role,
  onDone,
}: {
  entryId: string;
  tournamentId?: string;
  name: string;
  remaining: number;
  role: Role;
  onDone?: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!canManageTournaments(role) || remaining <= 0) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="w-fit"
      disabled={pending}
      onClick={() => {
        if (
          !window.confirm(
            `¿Bonificar la inscripción de ${name}? Queda cobrada a $0 (se regalan ${formatARS(remaining)}).`,
          )
        )
          return;
        start(async () => {
          const r = await waiveEntryFeeAction(entryId, tournamentId);
          if (r.ok) {
            toast.success("Inscripción bonificada.");
            onDone?.();
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      Bonificar inscripción
    </Button>
  );
}
