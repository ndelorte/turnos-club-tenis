import { NextResponse, type NextRequest } from "next/server";
import { cancelUnfilledMonthlyBlocks } from "@/server/notifications";

export const dynamic = "force-dynamic";

/**
 * Cron diario de Vercel (6:00 de Buenos Aires, ver vercel.json): cancela los bloques de torneo
 * mensual del día sin rivales y avisa a la coordinadora. Vercel manda `Authorization: Bearer
 * $CRON_SECRET`; sin esa variable configurada el endpoint no hace nada.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`)
    return NextResponse.json({ ok: false }, { status: 401 });
  const { cancelled } = await cancelUnfilledMonthlyBlocks();
  return NextResponse.json({ ok: true, cancelled: cancelled.length });
}
