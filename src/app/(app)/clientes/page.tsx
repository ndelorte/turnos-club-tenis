import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatARS } from "@/lib/format";
import { listClientsWithDebt } from "@/server/clients";
import { requirePageUser } from "@/server/session";
import { ClientSearch } from "./client-search";
import { NewClientButton } from "./client-form";

export const metadata = { title: "Clientes · Organizador de Turnos" };

export default async function ClientesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; deudores?: string }>;
}) {
  const user = await requirePageUser();
  const { q = "", deudores } = await searchParams;
  const onlyDebtors = deudores === "1";
  const clients = await listClientsWithDebt(user, { q, onlyDebtors });
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Clientes</h1>
        <NewClientButton />
      </div>
      <ClientSearch q={q} onlyDebtors={onlyDebtors} />
      {clients.length === 0 ? (
        <p className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
          No se encontraron clientes.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          <li className="flex justify-end gap-3 px-3 py-1.5 text-xs font-medium text-muted-foreground">
            <span>Teléfono</span>
            <span className="min-w-20 text-right">Deuda</span>
          </li>
          {clients.map((c) => (
            <li key={c.id}>
              <Link
                href={`/clientes/${c.id}`}
                className="flex items-center justify-between gap-2 p-3 hover:bg-accent"
              >
                <span className="font-medium">
                  {c.name} {c.isMember && <Badge variant="secondary">Socio</Badge>}{" "}
                  {c.isCoach && <Badge>Profe</Badge>}{" "}
                  {!c.active && <Badge variant="outline">Inactivo</Badge>}
                </span>
                <span className="flex items-center gap-3 text-sm">
                  <span className="text-muted-foreground">{c.phone ?? "sin teléfono"}</span>
                  <span
                    data-testid={`client-debt-${c.id}`}
                    className={`min-w-20 text-right font-semibold ${c.debt > 0 ? "text-destructive" : "text-muted-foreground"}`}
                    title="Deuda"
                  >
                    {formatARS(c.debt)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
