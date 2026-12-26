"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { markNotificationsReadAction } from "./actions";

export function MarkRead() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await markNotificationsReadAction();
          if (!r.ok) return void toast.error(r.error);
          router.refresh();
        })
      }
    >
      Marcar todos como leídos
    </Button>
  );
}
