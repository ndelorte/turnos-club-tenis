import Link from "next/link";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Página no encontrada · Organizador de Turnos" };

export default function NotFound() {
  return (
    <main className="mx-auto grid min-h-dvh max-w-md place-content-center gap-4 p-6 text-center">
      <p className="text-5xl font-bold text-primary" aria-hidden>
        404
      </p>
      <h1 className="text-xl font-bold">No encontramos esa página</h1>
      <p className="text-muted-foreground">
        El link puede estar vencido o la página ya no existe. Volvé a la grilla del día para seguir.
      </p>
      <div>
        <Button asChild size="lg">
          <Link href="/">Volver a Hoy</Link>
        </Button>
      </div>
    </main>
  );
}
