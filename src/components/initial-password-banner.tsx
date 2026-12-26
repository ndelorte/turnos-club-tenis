"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";

/**
 * Aviso de contraseña inicial. Se puede cerrar con la cruz (queda cerrado en este navegador); desaparece
 * solo, para siempre, cuando se cambia la contraseña.
 */
export function InitialPasswordBanner({ userId }: { userId: string }) {
  const key = `aviso-contrasena-inicial:${userId}`;
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(key) === "1") setHidden(true);
    } catch {
      /* sin almacenamiento: se muestra igual */
    }
  }, [key]);

  if (hidden) return null;
  return (
    <div
      role="status"
      className="flex items-center gap-2 bg-amber-100 px-3 py-2 text-sm text-amber-900"
    >
      <p className="flex-1 text-center">
        Estás usando una contraseña inicial.{" "}
        <Link href="/cuenta" className="font-semibold underline">
          Cambiala ahora
        </Link>
        .
      </p>
      <button
        type="button"
        aria-label="Cerrar aviso"
        className="shrink-0 rounded p-1 hover:bg-amber-200 pointer-coarse:p-2"
        onClick={() => {
          setHidden(true);
          try {
            localStorage.setItem(key, "1");
          } catch {
            /* sin almacenamiento: se cierra solo hasta recargar */
          }
        }}
      >
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}
