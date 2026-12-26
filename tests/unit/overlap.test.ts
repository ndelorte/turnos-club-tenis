import { describe, expect, it } from "vitest";
import { findConflicts, rangesOverlap } from "@/domain/overlap";

describe("rangesOverlap", () => {
  const r = (startMin: number, endMin: number) => ({ startMin, endMin });
  it("contiguos no se solapan", () => {
    expect(rangesOverlap(r(600, 660), r(660, 720))).toBe(false);
    expect(rangesOverlap(r(660, 720), r(600, 660))).toBe(false);
  });
  it("solapamiento parcial en ambos sentidos", () => {
    expect(rangesOverlap(r(600, 660), r(630, 720))).toBe(true);
    expect(rangesOverlap(r(630, 720), r(600, 660))).toBe(true);
  });
  it("contención e igualdad", () => {
    expect(rangesOverlap(r(600, 780), r(630, 690))).toBe(true);
    expect(rangesOverlap(r(630, 690), r(600, 780))).toBe(true);
    expect(rangesOverlap(r(600, 660), r(600, 660))).toBe(true);
  });
  it("disjuntos", () => {
    expect(rangesOverlap(r(600, 660), r(720, 780))).toBe(false);
  });
});

describe("findConflicts", () => {
  const base = { courtId: "c1", date: "2026-10-12", status: "CONFIRMADO" };
  const existing = [
    { id: 1, ...base, startMin: 600, endMin: 660 },
    { id: 2, ...base, courtId: "c2", startMin: 600, endMin: 660 },
    { id: 3, ...base, date: "2026-10-13", startMin: 600, endMin: 660 },
    { id: 4, ...base, status: "CANCELADO", startMin: 600, endMin: 660 },
    { id: 5, ...base, status: "LIBERADO", startMin: 600, endMin: 660 },
    { id: 6, ...base, startMin: 660, endMin: 720 },
  ];
  it("sólo cuenta turnos CONFIRMADOS de la misma cancha y fecha", () => {
    const c = findConflicts(
      { courtId: "c1", date: "2026-10-12", startMin: 630, endMin: 690 },
      existing,
    );
    expect(c.map((x) => x.id)).toEqual([1, 6]);
  });
  it("contiguo no conflictúa", () => {
    const c = findConflicts(
      { courtId: "c1", date: "2026-10-12", startMin: 720, endMin: 780 },
      existing,
    );
    expect(c).toEqual([]);
  });
  it("cancelados y liberados dejan la cancha libre", () => {
    const only = existing.filter((e) => e.status !== "CONFIRMADO");
    expect(
      findConflicts({ courtId: "c1", date: "2026-10-12", startMin: 600, endMin: 660 }, only),
    ).toEqual([]);
  });
});
