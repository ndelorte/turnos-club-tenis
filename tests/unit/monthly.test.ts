import { describe, expect, it } from "vitest";
import { priceForMonth, studentFeeForMonth, studentPlanForMonth } from "@/domain/monthly";

describe("priceForMonth", () => {
  const rows = [
    { effectiveFrom: "2026-01", monthlyPrice: 50000 },
    { effectiveFrom: "2026-07", monthlyPrice: 60000 },
    { effectiveFrom: "2026-10", monthlyPrice: 70000 },
  ];
  it("usa la última fila vigente en el mes", () => {
    expect(priceForMonth(rows, "2026-01")).toBe(50000);
    expect(priceForMonth(rows, "2026-06")).toBe(50000);
    expect(priceForMonth(rows, "2026-07")).toBe(60000);
    expect(priceForMonth(rows, "2026-09")).toBe(60000);
    expect(priceForMonth(rows, "2026-10")).toBe(70000);
    expect(priceForMonth(rows, "2027-05")).toBe(70000);
  });
  it("antes de la primera fila usa la primera; sin filas, 0", () => {
    expect(priceForMonth(rows, "2025-12")).toBe(50000);
    expect(priceForMonth([], "2026-01")).toBe(0);
  });
  it("no depende del orden y desempata por createdAt", () => {
    expect(priceForMonth([...rows].reverse(), "2026-08")).toBe(60000);
    const t = (n: number) => new Date(2026, 0, n);
    expect(
      priceForMonth(
        [
          { effectiveFrom: "2026-03", monthlyPrice: 1, createdAt: t(2) },
          { effectiveFrom: "2026-03", monthlyPrice: 2, createdAt: t(1) },
        ],
        "2026-03",
      ),
    ).toBe(1);
  });
});

describe("studentFeeForMonth", () => {
  const group = [{ effectiveFrom: "2026-01", monthlyPrice: 30000 }];
  const plans = [
    { effectiveFrom: "2026-09", timesPerWeek: 2, monthlyPrice: 40000 },
    { effectiveFrom: "2026-11", timesPerWeek: 3, monthlyPrice: 55000 },
    { effectiveFrom: "2027-01", timesPerWeek: null, monthlyPrice: null },
  ];

  it("sin frecuencia cargada usa la cuota del grupo", () => {
    expect(studentFeeForMonth(group, [], "2026-10")).toBe(30000);
    expect(studentFeeForMonth(group, plans, "2026-08")).toBe(30000);
    expect(studentPlanForMonth(plans, "2026-08")).toBeNull();
  });

  it("usa la frecuencia vigente en el mes y no toca los meses anteriores", () => {
    expect(studentFeeForMonth(group, plans, "2026-09")).toBe(40000);
    expect(studentFeeForMonth(group, plans, "2026-10")).toBe(40000);
    expect(studentFeeForMonth(group, plans, "2026-12")).toBe(55000);
    expect(studentPlanForMonth(plans, "2026-12")?.timesPerWeek).toBe(3);
  });

  it("quitar la frecuencia vuelve a la cuota del grupo", () => {
    expect(studentFeeForMonth(group, plans, "2027-02")).toBe(30000);
  });

  it("a igual mes gana la carga más reciente", () => {
    const same = [
      { effectiveFrom: "2026-11", timesPerWeek: 1, monthlyPrice: 25000, createdAt: new Date(1) },
      { effectiveFrom: "2026-11", timesPerWeek: 2, monthlyPrice: 40000, createdAt: new Date(2) },
    ];
    expect(studentFeeForMonth(group, same, "2026-11")).toBe(40000);
  });
});
