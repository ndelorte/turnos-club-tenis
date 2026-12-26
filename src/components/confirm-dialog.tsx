"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Ventana de confirmación Sí / No (en lugar del `confirm` del navegador). */
export function ConfirmDialog({
  open,
  title,
  message,
  yesLabel = "Sí",
  noLabel = "No",
  pending = false,
  onYes,
  onNo,
}: {
  open: boolean;
  title: string;
  message: string;
  yesLabel?: string;
  noLabel?: string;
  pending?: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onNo()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <p className="text-sm">{message}</p>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onNo} disabled={pending}>
            {noLabel}
          </Button>
          <Button type="button" onClick={onYes} disabled={pending}>
            {yesLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
