"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div role="alert" className="mx-auto grid max-w-md gap-4 py-12 text-center">
      <h1 className="text-xl font-bold">Algo salió mal</h1>
      <p className="text-muted-foreground">
        No pudimos cargar esta pantalla. Probá de nuevo; si sigue fallando, volvé a Hoy.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="lg" onClick={reset}>
          Reintentar
        </Button>
        <Button asChild size="lg" variant="outline">
          <Link href="/">Volver a Hoy</Link>
        </Button>
      </div>
    </div>
  );
}
