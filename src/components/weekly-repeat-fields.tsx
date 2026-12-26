"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface RepeatState {
  enabled: boolean;
  until: string;
}

export function WeeklyRepeatFields({
  value,
  onChange,
}: {
  value: RepeatState;
  onChange: (v: RepeatState) => void;
}) {
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          className="size-4"
          checked={value.enabled}
          onChange={(e) => onChange({ ...value, enabled: e.target.checked })}
        />
        Repetir semanalmente
      </label>
      {value.enabled && (
        <div className="grid gap-2">
          <Label htmlFor="rep-until">Hasta (opcional, vacío = sin fin)</Label>
          <Input
            id="rep-until"
            type="date"
            value={value.until}
            onChange={(e) => onChange({ ...value, until: e.target.value })}
          />
        </div>
      )}
    </div>
  );
}
