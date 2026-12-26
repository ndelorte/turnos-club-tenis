"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Buscador de clientes: filtra la lista mientras se escribe (con una pausa breve), sin recargar. */
export function ClientSearch({ q, onlyDebtors }: { q: string; onlyDebtors: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const [text, setText] = useState(q);
  const [debtors, setDebtors] = useState(onlyDebtors);
  const first = useRef(true);

  function go(nextText: string, nextDebtors: boolean) {
    const p = new URLSearchParams();
    if (nextText.trim()) p.set("q", nextText);
    if (nextDebtors) p.set("deudores", "1");
    const qs = p.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => go(text, debtors), 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, debtors]);

  return (
    <form
      className="flex gap-2"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        go(text, debtors);
      }}
    >
      <Input
        name="q"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Buscar por nombre o teléfono…"
        aria-label="Buscar"
        autoComplete="off"
      />
      <label className="flex items-center gap-2 whitespace-nowrap text-sm">
        <input
          type="checkbox"
          name="deudores"
          value="1"
          checked={debtors}
          onChange={(e) => setDebtors(e.target.checked)}
          className="size-4"
        />
        Solo deudores
      </label>
      <Button type="submit">Buscar</Button>
    </form>
  );
}
