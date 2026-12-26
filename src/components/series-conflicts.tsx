import { formatDateLong, minToHHmm } from "@/domain/time";
import type { DateConflict } from "@/server/recurring";

export function SeriesConflicts({ conflicts }: { conflicts: DateConflict[] }) {
  return (
    <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm" role="alert">
      <p className="mb-2 font-semibold text-amber-900">
        {conflicts.length} {conflicts.length === 1 ? "fecha tiene" : "fechas tienen"} conflicto. No
        se pisa ningún turno existente.
      </p>
      <ul className="max-h-40 list-disc space-y-0.5 overflow-auto pl-5">
        {conflicts.map((c) => (
          <li key={c.date}>
            {formatDateLong(c.date)}:{" "}
            {c.conflicts
              .map((x) => `${x.label} (${minToHHmm(x.startMin)}–${minToHHmm(x.endMin)})`)
              .join(", ")}
          </li>
        ))}
      </ul>
    </div>
  );
}
