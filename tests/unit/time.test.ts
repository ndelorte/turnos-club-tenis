import { describe, expect, it } from "vitest";
import {
  addDays,
  paidOnInstant,
  clubDateOf,
  clubDayRange,
  clubNow,
  clubRange,
  compareDates,
  datesInRange,
  diffDays,
  durationOptions,
  formatDateLong,
  formatDateShort,
  formatDuration,
  halfHourBlocks,
  hhmmToMin,
  isOnGrid,
  isValidDateStr,
  minToHHmm,
  minToLabel,
  paymentInstantFor,
  monthOf,
  monthsBetween,
  isValidMonth,
  slotLabel,
  slotStarts,
  startOfWeek,
  todayInClub,
  validateSlot,
  weekdayOf,
} from "@/domain/time";

describe("minToHHmm / hhmmToMin", () => {
  it("convierte ida y vuelta", () => {
    expect(minToHHmm(480)).toBe("08:00");
    expect(minToHHmm(1380)).toBe("23:00");
    expect(minToHHmm(0)).toBe("00:00");
    expect(minToHHmm(1440)).toBe("24:00");
    expect(hhmmToMin("08:30")).toBe(510);
    expect(hhmmToMin("8:30")).toBe(510);
    expect(hhmmToMin(" 23:00 ")).toBe(1380);
    expect(hhmmToMin("24:00")).toBe(1440);
  });
  it("rechaza formatos inválidos", () => {
    expect(hhmmToMin("25:00")).toBeNull();
    expect(hhmmToMin("24:30")).toBeNull();
    expect(hhmmToMin("12:60")).toBeNull();
    expect(hhmmToMin("abc")).toBeNull();
    expect(hhmmToMin("1230")).toBeNull();
    expect(() => minToHHmm(-1)).toThrow();
    expect(() => minToHHmm(1441)).toThrow();
    expect(() => minToHHmm(10.5)).toThrow();
  });
});

describe("validateSlot", () => {
  it("acepta 1:00, 1:30, 2:00, 2:30 en grilla", () => {
    expect(validateSlot(480, 540)).toBeNull();
    expect(validateSlot(480, 570)).toBeNull();
    expect(validateSlot(510, 630)).toBeNull();
    expect(validateSlot(480, 630)).toBeNull();
  });
  it("rechaza duraciones menores a 1 h", () => {
    expect(validateSlot(480, 510)).toBe("TOO_SHORT");
    expect(validateSlot(480, 525)).toBe("END_NOT_ON_GRID");
  });
  it("rechaza 1:15 y similares", () => {
    expect(validateSlot(480, 555)).toBe("END_NOT_ON_GRID");
  });
  it("rechaza inicio fuera de grilla", () => {
    expect(validateSlot(485, 575)).toBe("START_NOT_ON_GRID");
    expect(validateSlot(495, 600)).toBe("START_NOT_ON_GRID");
  });
  it("rechaza fin <= inicio y valores no enteros / fuera del día", () => {
    expect(validateSlot(600, 600)).toBe("OUT_OF_DAY");
    expect(validateSlot(600, 540)).toBe("OUT_OF_DAY");
    expect(validateSlot(-30, 60)).toBe("OUT_OF_DAY");
    expect(validateSlot(1380, 1500)).toBe("OUT_OF_DAY");
    expect(validateSlot(480.5, 600)).toBe("NOT_INTEGER");
  });
  it("isOnGrid", () => {
    expect(isOnGrid(480)).toBe(true);
    expect(isOnGrid(481)).toBe(false);
    expect(isOnGrid(0.5)).toBe(false);
  });
});

describe("helpers de grilla", () => {
  it("formatDuration", () => {
    expect(formatDuration(60)).toBe("1:00");
    expect(formatDuration(90)).toBe("1:30");
    expect(formatDuration(150)).toBe("2:30");
  });
  it("slotStarts deja lugar para 1 h", () => {
    const s = slotStarts(480, 1200);
    expect(s[0]).toBe(480);
    expect(s[s.length - 1]).toBe(1140); // 19:00 -> 20:00
    expect(slotStarts(480, 500)).toEqual([]);
  });
  it("durationOptions", () => {
    expect(durationOptions(1080, 1200)).toEqual([60, 90, 120]);
    expect(durationOptions(1170, 1200)).toEqual([]);
  });
  it("halfHourBlocks", () => {
    expect(halfHourBlocks(1110, 1200)).toEqual([1110, 1140, 1170]);
  });
});

describe("fechas", () => {
  it("isValidDateStr", () => {
    expect(isValidDateStr("2026-10-10")).toBe(true);
    expect(isValidDateStr("2024-02-29")).toBe(true);
    expect(isValidDateStr("2026-02-29")).toBe(false);
    expect(isValidDateStr("2026-13-01")).toBe(false);
    expect(isValidDateStr("2026-1-1")).toBe(false);
    expect(isValidDateStr("hola")).toBe(false);
  });
  it("weekdayOf", () => {
    expect(weekdayOf("2026-10-10")).toBe(6); // sábado
    expect(weekdayOf("2026-10-11")).toBe(0); // domingo
    expect(weekdayOf("2026-10-12")).toBe(1);
  });
  it("addDays cruza mes y año", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2026-10-10", 7)).toBe("2026-10-17");
  });
  it("diffDays y compareDates", () => {
    expect(diffDays("2026-10-10", "2026-10-17")).toBe(7);
    expect(diffDays("2026-12-25", "2027-01-01")).toBe(7);
    expect(compareDates("2026-01-01", "2026-01-02")).toBe(-1);
    expect(compareDates("2026-01-02", "2026-01-02")).toBe(0);
    expect(compareDates("2026-01-03", "2026-01-02")).toBe(1);
  });
  it("startOfWeek devuelve el lunes", () => {
    expect(startOfWeek("2026-10-10")).toBe("2026-10-05"); // sábado -> lunes
    expect(startOfWeek("2026-10-11")).toBe("2026-10-05"); // domingo
    expect(startOfWeek("2026-10-05")).toBe("2026-10-05");
  });
  it("datesInRange", () => {
    expect(datesInRange("2026-10-30", "2026-11-02")).toEqual([
      "2026-10-30",
      "2026-10-31",
      "2026-11-01",
      "2026-11-02",
    ]);
    expect(datesInRange("2026-10-30", "2026-10-29")).toEqual([]);
  });
  it("clubNow usa la zona Buenos Aires (UTC-3)", () => {
    // 2026-10-10 02:30 UTC == 2026-10-09 23:30 en Buenos Aires
    const n = clubNow(new Date("2026-10-10T02:30:00Z"));
    expect(n.date).toBe("2026-10-09");
    expect(n.minutes).toBe(23 * 60 + 30);
    expect(todayInClub(new Date("2026-10-10T03:00:00Z"))).toBe("2026-10-10");
    expect(clubNow(new Date("2026-10-10T03:00:00Z")).minutes).toBe(0);
  });
  it("formatos", () => {
    expect(formatDateLong("2026-10-10")).toBe("Sábado 10 de octubre");
    expect(formatDateShort("2026-10-10")).toBe("10/10/2026");
  });
});

describe("rangos de día del club", () => {
  it("clubDayRange cubre medianoche a medianoche en UTC-3", () => {
    const r = clubDayRange("2026-10-10");
    expect(r.from.toISOString()).toBe("2026-10-10T03:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-10-11T03:00:00.000Z");
    expect(() => clubDayRange("2026-02-31")).toThrow();
  });
  it("paymentInstantFor: turno de un día pasado se imputa a ese día; hoy o futuro, al momento del cobro", () => {
    const now = new Date("2026-10-15T15:00:00Z"); // 12:00 BA del 15/10
    // ayer 18:00–19:30 → ayer 19:30 BA
    expect(paymentInstantFor("2026-10-14", 1170, now).toISOString()).toBe(
      "2026-10-14T22:30:00.000Z",
    );
    // termina a medianoche: queda en el mismo día (23:59 BA)
    expect(clubDateOf(paymentInstantFor("2026-10-14", 1440, now))).toBe("2026-10-14");
    expect(paymentInstantFor("2026-10-15", 600, now)).toBe(now);
    expect(paymentInstantFor("2026-10-20", 600, now)).toBe(now);
  });
  it("clubRange incluye el día final", () => {
    const r = clubRange("2026-10-10", "2026-10-12");
    expect(r.from.toISOString()).toBe("2026-10-10T03:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-10-13T03:00:00.000Z");
  });
  it("clubDateOf devuelve la fecha local", () => {
    expect(clubDateOf(new Date("2026-10-10T02:59:59Z"))).toBe("2026-10-09");
    expect(clubDateOf(new Date("2026-10-10T03:00:00Z"))).toBe("2026-10-10");
  });
});

describe("planilla: etiquetas y meses", () => {
  it("slotLabel como la planilla ('8:00 a 8:30')", () => {
    expect(slotLabel(480)).toBe("8:00 a 8:30");
    expect(slotLabel(510)).toBe("8:30 a 9:00");
    expect(slotLabel(1350)).toBe("22:30 a 23:00");
    expect(minToLabel(600)).toBe("10:00");
  });
  it("meses", () => {
    expect(monthOf("2026-10-15")).toBe("2026-10");
    expect(isValidMonth("2026-10")).toBe(true);
    expect(isValidMonth("2026-13")).toBe(false);
    expect(isValidMonth("2026-1")).toBe(false);
    expect(monthsBetween("2026-11", "2027-02")).toEqual([
      "2026-11",
      "2026-12",
      "2027-01",
      "2027-02",
    ]);
    expect(monthsBetween("2026-11", "2026-11")).toEqual(["2026-11"]);
    expect(monthsBetween("2026-12", "2026-11")).toEqual([]);
  });
});

describe("paidOnInstant", () => {
  const now = new Date("2026-11-06T15:30:00Z"); // 12:30 BA
  it("hoy o sin fecha anterior: el momento del cobro", () => {
    expect(paidOnInstant("2026-11-06", now)).toEqual(now);
  });
  it("un día pasado: ese día a la misma hora del club", () => {
    expect(paidOnInstant("2026-11-04", now).toISOString()).toBe("2026-11-04T15:30:00.000Z");
  });
});
