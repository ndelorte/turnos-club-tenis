import { describe, expect, it } from "vitest";
import { formatDayMonth } from "@/domain/time";
import { bookingTypeLabel } from "@/domain/types";
import { amountLabel } from "@/lib/format";
import { SETTING_DEFAULTS } from "@/server/settings";

describe("rótulos", () => {
  it("un partido de torneo usa el nombre del formato, no 'Torneo single/doble' (el tipo se llama «Torneo mensual»)", () => {
    expect(bookingTypeLabel("TORNEO_SINGLE_DOBLE", "MENSUAL")).toBe("Torneo mensual");
    expect(bookingTypeLabel("TORNEO_SINGLE_DOBLE", "INTERPARQUE")).toBe("Interparque");
    expect(bookingTypeLabel("TORNEO_EQUIPOS", "EQUIPOS")).toBe("Torneo por equipos");
  });
  it("sin formato usa el rótulo del tipo", () => {
    expect(bookingTypeLabel("DIA")).toBe("Turno del día");
    expect(bookingTypeLabel("TORNEO_SINGLE_DOBLE", null)).toBe("Torneo mensual");
    expect(bookingTypeLabel("TORNEO_SINGLE_DOBLE", "XXX")).toBe("Torneo mensual");
  });
  it("formatDayMonth", () => {
    expect(formatDayMonth("2026-10-13")).toBe("13/10");
  });
  it("el importe del bloque muestra deuda, avance o pagado, y nada con precio 0", () => {
    expect(amountLabel({ due: 9000, paid: 0 })).toMatch(/^Debe \$\s9\.000$/);
    expect(amountLabel({ due: 9000, paid: 4500 })).toMatch(/^\$\s4\.500 de \$\s9\.000$/);
    expect(amountLabel({ due: 9000, paid: 9000 })).toMatch(/^\$\s9\.000 ✓$/);
    expect(amountLabel({ due: 0, paid: 0 })).toBeNull();
  });
  it("el nombre del club por defecto es Club de Tenis Demo", () => {
    expect(SETTING_DEFAULTS.club_name).toBe("Club de Tenis Demo");
  });
});
