import { describe, expect, it } from "vitest";
import { availability, becameFree, clipWindow } from "@/domain/free-slots";

const C = ["c1", "c2"];
const W = { startMin: 19 * 60, endMin: 21 * 60 };
const occ = (courtId: string, from: number, to: number) => ({
  courtId,
  startMin: from * 60,
  endMin: to * 60,
});

describe("lugar libre en una franja", () => {
  it("todo ocupado: no hay lugar", () => {
    expect(availability(C, [occ("c1", 18, 22), occ("c2", 19, 21)], W).free).toBe(false);
  });

  it("libre en canchas distintas por media hora: hay lugar, no continuado", () => {
    const a = availability(C, [occ("c1", 19, 20), occ("c2", 20, 21)], W);
    expect(a).toEqual({ free: true, continuous: [] });
  });

  it("una cancha libre toda la franja: continuado en esa cancha", () => {
    expect(availability(C, [occ("c1", 19, 21)], W)).toEqual({ free: true, continuous: ["c2"] });
  });

  it("una media hora sin cancha libre alcanza para que no haya lugar", () => {
    expect(availability(C, [occ("c1", 19, 20), occ("c2", 19.5, 21)], W).free).toBe(false);
  });

  it("mover un turno de cancha no cambia la disponibilidad", () => {
    const before = availability(C, [occ("c1", 19, 21), occ("c2", 19, 21)], W);
    const after = availability(C, [occ("c2", 19, 21), occ("c2", 17, 19), occ("c1", 19, 21)], W);
    expect(becameFree(before, after)).toBe(false);
  });

  it("avisa sólo cuando pasa de no haber lugar a haber", () => {
    const full = availability(C, [occ("c1", 19, 21), occ("c2", 19, 21)], W);
    const freed = availability(C, [occ("c1", 19, 21)], W);
    expect(becameFree(full, freed)).toBe(true);
    expect(becameFree(freed, freed)).toBe(false);
  });

  it("sin canchas o franja vacía: no hay lugar", () => {
    expect(availability([], [], W).free).toBe(false);
    expect(availability(C, [], { startMin: 600, endMin: 600 }).free).toBe(false);
  });

  it("recorta la franja al horario del club", () => {
    expect(clipWindow(W, { openMin: 480, closeMin: 1200, closed: false })).toEqual({
      startMin: 1140,
      endMin: 1200,
    });
    expect(clipWindow(W, { openMin: 480, closeMin: 1140, closed: false })).toBeNull();
    expect(clipWindow(W, { openMin: 480, closeMin: 1380, closed: true })).toBeNull();
    expect(clipWindow(W, undefined)).toBeNull();
  });
});
