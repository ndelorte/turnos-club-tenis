import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { AppError } from "@/server/errors";
import { getTournament } from "@/server/tournaments";
import { requirePageUser } from "@/server/session";
import { TournamentDetail } from "./tournament-detail";

export default async function TorneoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePageUser();
  let t;
  try {
    t = await getTournament(user, id);
  } catch (e) {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  }
  return (
    <div className="grid gap-4">
      <Button asChild variant="ghost" size="sm" className="w-fit">
        <Link href="/torneos">← Torneos</Link>
      </Button>
      <TournamentDetail
        role={user.role}
        tournament={{
          id: t.id,
          name: t.name,
          kind: t.kind,
          format: t.format,
          master: t.master,
          liga: t.liga,
          startDate: t.startDate,
          endDate: t.endDate,
          entryFee: t.entryFee,
        }}
        teams={t.teams}
        entries={t.entries.map((e) => ({
          id: e.id,
          name: e.name,
          category: e.category,
          modality: e.modality,
          level: e.level,
          pairId: e.pairId,
          teamId: e.teamId,
          bookingId: e.bookingId,
          cancelled: e.cancelled,
          discountPct: e.discountPct,
          fee: e.fee,
          clients: e.clients,
          paid: e.paid,
          status: e.status,
          payments: e.payments.map((p) => ({
            id: p.id,
            amount: p.amount,
            method: p.method,
            voided: p.voided,
            paidAt: p.paidAt.toISOString(),
            notes: p.notes,
          })),
        }))}
      />
    </div>
  );
}
