import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPENING_HOURS,
  assertValidBookingRange,
  checkWeekdayWithinHours,
  checkWithinHours,
  hoursForDate,
  isInPast,
} from "@/domain/schedule";
import { DomainError } from "@/domain/types";

const H = DEFAULT_OPENING_HOURS;
// 2026-10-12 lunes, 2026-10-10 sábado, 2026-10-11 domingo
describe("horarios de apertura", () => {
  it("defaults: Lun–Vie 08–23, Sáb–Dom 08–20", () => {
    expect(hoursForDate(H, "2026-10-12")).toMatchObject({ openMin: 480, closeMin: 1380 });
    expect(hoursForDate(H, "2026-10-10")).toMatchObject({ openMin: 480, closeMin: 1200 });
    expect(hoursForDate(H, "2026-10-11")).toMatchObject({ openMin: 480, closeMin: 1200 });
  });
  it("bordes de semana: 08:00 inicio y 23:00 fin válidos", () => {
    expect(checkWithinHours(H, "2026-10-12", 480, 540)).toBeNull();
    expect(checkWithinHours(H, "2026-10-12", 1320, 1380)).toBeNull();
  });
  it("fuera de horario", () => {
    expect(checkWithinHours(H, "2026-10-12", 450, 540)).toBe("OUTSIDE_HOURS");
    expect(checkWithinHours(H, "2026-10-12", 1350, 1410)).toBe("OUTSIDE_HOURS");
  });
  it("finde cierra a las 20:00", () => {
    expect(checkWithinHours(H, "2026-10-10", 1140, 1200)).toBeNull();
    expect(checkWithinHours(H, "2026-10-10", 1170, 1230)).toBe("OUTSIDE_HOURS");
    expect(checkWithinHours(H, "2026-10-11", 1200, 1260)).toBe("OUTSIDE_HOURS");
  });
  it("día cerrado o sin fila", () => {
    const closed = H.map((h) => (h.weekday === 1 ? { ...h, closed: true } : h));
    expect(checkWithinHours(closed, "2026-10-12", 600, 660)).toBe("CLOSED_DAY");
    expect(checkWithinHours([], "2026-10-12", 600, 660)).toBe("CLOSED_DAY");
    expect(checkWeekdayWithinHours(closed, 1, 600, 660)).toBe("CLOSED_DAY");
    expect(checkWeekdayWithinHours(H, 6, 1170, 1230)).toBe("OUTSIDE_HOURS");
    expect(checkWeekdayWithinHours(H, 6, 600, 660)).toBeNull();
  });
  it("horarios configurables", () => {
    const custom = H.map((h) => (h.weekday === 6 ? { ...h, closeMin: 1320 } : h));
    expect(checkWithinHours(custom, "2026-10-10", 1260, 1320)).toBeNull();
  });
});

describe("assertValidBookingRange", () => {
  const ok = { hours: H, date: "2026-10-12", startMin: 600, endMin: 660 };
  it("no lanza si es válido", () => {
    expect(() => assertValidBookingRange(ok)).not.toThrow();
  });
  it("lanza DomainError con código", () => {
    const run = (o: Partial<typeof ok>) => {
      try {
        assertValidBookingRange({ ...ok, ...o });
      } catch (e) {
        return e as DomainError;
      }
      return null;
    };
    expect(run({ endMin: 630 })?.code).toBe("INVALID_SLOT_TOO_SHORT");
    expect(run({ endMin: 675 })?.code).toBe("INVALID_SLOT_END_NOT_ON_GRID");
    expect(run({ startMin: 1350, endMin: 1410 })?.code).toBe("OUTSIDE_HOURS");
    expect(run({ date: "2026-10-12", hours: [] })?.code).toBe("CLOSED_DAY");
    expect(run({ endMin: 630 })).toBeInstanceOf(DomainError);
  });
});

describe("isInPast", () => {
  // 2026-10-10 15:00 en Buenos Aires = 18:00Z
  const now = new Date("2026-10-10T18:00:00Z");
  it("día anterior es pasado, posterior futuro", () => {
    expect(isInPast("2026-10-09", 1200, now)).toBe(true);
    expect(isInPast("2026-10-11", 480, now)).toBe(false);
  });
  it("mismo día compara por hora de inicio", () => {
    expect(isInPast("2026-10-10", 14 * 60, now)).toBe(true);
    expect(isInPast("2026-10-10", 15 * 60, now)).toBe(false);
    expect(isInPast("2026-10-10", 15 * 60 + 30, now)).toBe(false);
  });
  it("tolera un walk-in dentro del bloque de 30' actual", () => {
    const at = (h: number, m: number) => new Date(Date.UTC(2026, 9, 10, h + 3, m));
    expect(isInPast("2026-10-10", 600, at(10, 10))).toBe(false);
    expect(isInPast("2026-10-10", 600, at(10, 29))).toBe(false);
    expect(isInPast("2026-10-10", 600, at(10, 31))).toBe(true);
    expect(isInPast("2026-10-10", 570, at(10, 10))).toBe(true);
  });
});
