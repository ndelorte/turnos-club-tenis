import { describe, expect, it } from "vitest";
import { expandSeries, firstOnOrAfter, horizonDate, weeksBetween } from "@/domain/recurrence";
import { weekdayOf } from "@/domain/time";

describe("firstOnOrAfter", () => {
  it("devuelve la misma fecha si coincide", () => {
    expect(firstOnOrAfter(1, "2026-10-12")).toBe("2026-10-12");
  });
  it("avanza al próximo día de semana", () => {
    expect(firstOnOrAfter(1, "2026-10-10")).toBe("2026-10-12"); // sáb -> lun
    expect(firstOnOrAfter(6, "2026-10-12")).toBe("2026-10-17");
    expect(firstOnOrAfter(0, "2026-10-12")).toBe("2026-10-18");
  });
});

describe("horizonDate", () => {
  it("26 semanas por defecto", () => {
    expect(horizonDate("2026-10-10")).toBe("2027-04-10");
    expect(horizonDate("2026-10-10", 1)).toBe("2026-10-17");
  });
});

describe("expandSeries", () => {
  it("vigencia con fin", () => {
    expect(
      expandSeries({
        weekday: 1,
        validFrom: "2026-10-12",
        validUntil: "2026-11-02",
        to: "2027-04-10",
      }),
    ).toEqual(["2026-10-12", "2026-10-19", "2026-10-26", "2026-11-02"]);
  });
  it("sin fin se corta en el horizonte", () => {
    const dates = expandSeries({
      weekday: 1,
      validFrom: "2026-10-12",
      to: horizonDate("2026-10-10"),
    });
    expect(dates[0]).toBe("2026-10-12");
    expect(dates.at(-1)! <= "2027-04-10").toBe(true);
    expect(dates.every((d) => weekdayOf(d) === 1)).toBe(true);
    expect(dates.length).toBe(26);
  });
  it("validFrom en otro día de semana arranca en el primero que coincide", () => {
    expect(
      expandSeries({ weekday: 3, validFrom: "2026-10-12", validUntil: null, to: "2026-10-31" }),
    ).toEqual(["2026-10-14", "2026-10-21", "2026-10-28"]);
  });
  it("cruce de año", () => {
    expect(expandSeries({ weekday: 4, validFrom: "2026-12-17", to: "2027-01-14" })).toEqual([
      "2026-12-17",
      "2026-12-24",
      "2026-12-31",
      "2027-01-07",
      "2027-01-14",
    ]);
  });
  it("from restringe el inicio (extensión idempotente)", () => {
    const all = expandSeries({ weekday: 1, validFrom: "2026-10-12", to: "2026-12-31" });
    const part = expandSeries({
      weekday: 1,
      validFrom: "2026-10-12",
      from: "2026-11-02",
      to: "2026-12-31",
    });
    expect(part).toEqual(all.filter((d) => d >= "2026-11-02"));
  });
  it("from anterior a validFrom no adelanta fechas", () => {
    expect(
      expandSeries({ weekday: 1, validFrom: "2026-10-12", from: "2026-01-01", to: "2026-10-20" }),
    ).toEqual(["2026-10-12", "2026-10-19"]);
  });
  it("rango vacío", () => {
    expect(expandSeries({ weekday: 1, validFrom: "2026-10-12", to: "2026-10-11" })).toEqual([]);
    expect(
      expandSeries({
        weekday: 1,
        validFrom: "2026-10-12",
        validUntil: "2026-10-11",
        to: "2027-01-01",
      }),
    ).toEqual([]);
  });
  it("incluye extremos", () => {
    expect(
      expandSeries({
        weekday: 1,
        validFrom: "2026-10-12",
        validUntil: "2026-10-19",
        to: "2026-10-19",
      }),
    ).toEqual(["2026-10-12", "2026-10-19"]);
  });
  it("weeksBetween", () => {
    expect(weeksBetween("2026-10-12", "2026-11-02")).toBe(3);
  });
});
