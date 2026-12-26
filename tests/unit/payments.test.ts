import { describe, expect, it } from "vitest";
import {
  credit,
  debt,
  groupTotalDue,
  splitEven,
  paymentStatus,
  paymentStatusFor,
  sumActive,
} from "@/domain/payments";

describe("estado de pago derivado", () => {
  it("PENDIENTE / SENA / PAGADO", () => {
    expect(paymentStatus(10000, 0)).toBe("PENDIENTE");
    expect(paymentStatus(10000, 1)).toBe("SENA");
    expect(paymentStatus(10000, 9999)).toBe("SENA");
    expect(paymentStatus(10000, 10000)).toBe("PAGADO");
    expect(paymentStatus(10000, 12000)).toBe("PAGADO");
  });
  it("precio 0 -> PAGADO", () => {
    expect(paymentStatus(0, 0)).toBe("PAGADO");
  });
  it("ignora pagos anulados", () => {
    const ps = [
      { amount: 5000, voided: false },
      { amount: 5000, voided: true },
    ];
    expect(sumActive(ps)).toBe(5000);
    expect(paymentStatusFor(10000, ps)).toBe("SENA");
    expect(paymentStatusFor(10000, [{ amount: 10000, voided: true }])).toBe("PENDIENTE");
    expect(sumActive([])).toBe(0);
  });
  it("deuda y saldo a favor", () => {
    expect(debt(10000, 4000)).toBe(6000);
    expect(debt(10000, 12000)).toBe(0);
    expect(credit(10000, 12000)).toBe(2000);
    expect(credit(10000, 4000)).toBe(0);
  });
  it("grupal: deuda = price × participantes − pagos", () => {
    expect(groupTotalDue(5000, 4)).toBe(20000);
    expect(groupTotalDue(5000, 0)).toBe(0);
    expect(groupTotalDue(5000, -1)).toBe(0);
    expect(debt(groupTotalDue(5000, 4), 7000)).toBe(13000);
  });
});

describe("splitEven (localía en partes, una por jugadora)", () => {
  it("reparte en partes iguales y el resto va a las primeras", () => {
    expect(splitEven(60000, 6)).toEqual([10000, 10000, 10000, 10000, 10000, 10000]);
    expect(splitEven(10003, 4)).toEqual([2501, 2501, 2501, 2500]);
    expect(splitEven(10003, 4).reduce((a, b) => a + b, 0)).toBe(10003);
  });
  it("sin saldo o sin partes", () => {
    expect(splitEven(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(splitEven(500, 0)).toEqual([]);
  });
});
