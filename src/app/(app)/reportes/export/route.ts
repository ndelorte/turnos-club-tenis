import { NextResponse, type NextRequest } from "next/server";
import { assertRole } from "@/server/auth";
import { AppError } from "@/server/errors";
import { occupancyCsv, occupancyReport, revenueCsv, revenueReport } from "@/server/reports";
import { getCurrentUser } from "@/server/session";

/** Export CSV. El rol ADMIN se verifica acá, en el servidor. */
export async function GET(req: NextRequest) {
  try {
    const user = assertRole(await getCurrentUser(), "ADMIN");
    const q = req.nextUrl.searchParams;
    const from = q.get("desde") ?? "";
    const to = q.get("hasta") ?? "";
    const tipo = q.get("tipo");
    let body: string;
    if (tipo === "ocupacion") body = occupancyCsv(await occupancyReport(user, { from, to }));
    else if (tipo === "recaudacion")
      body = revenueCsv(
        await revenueReport(user, {
          from,
          to,
          groupBy: q.get("agrupar") === "mes" ? "month" : "day",
        }),
      );
    else return NextResponse.json({ error: "Tipo de reporte inválido." }, { status: 400 });
    return new NextResponse("﻿" + body, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${tipo}-${from}_${to}.csv"`,
      },
    });
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(e);
    return NextResponse.json({ error: "Error inesperado." }, { status: 500 });
  }
}
