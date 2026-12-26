import { describe, expect, it } from "vitest";
import {
  DEFAULT_WA_TEMPLATES,
  buildWhatsAppLink,
  normalizeArPhone,
  renderTemplate,
} from "@/domain/whatsapp";

describe("normalizeArPhone", () => {
  it.each([
    ["11 1234-5678", "5491112345678"],
    ["1112345678", "5491112345678"],
    ["1234-5678", "5491112345678"],
    ["011 1234-5678", "5491112345678"],
    ["011 15 1234-5678", "5491112345678"],
    ["15 1234-5678", "5491112345678"],
    ["+54 9 11 1234-5678", "5491112345678"],
    ["+5491112345678", "5491112345678"],
    ["+54 11 1234-5678", "5491112345678"],
    ["0054 9 11 1234 5678", "5491112345678"],
    ["0351 15 612-3456", "5493516123456"],
    ["351 6123456", "5493516123456"],
    ["(0351) 15-6123456", "5493516123456"],
    ["+54 9 351 612 3456", "5493516123456"],
    ["02966 15 123456", "5492966123456"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeArPhone(input)).toBe(expected);
  });
  it("inválidos", () => {
    expect(normalizeArPhone("")).toBeNull();
    expect(normalizeArPhone(null)).toBeNull();
    expect(normalizeArPhone(undefined)).toBeNull();
    expect(normalizeArPhone("abc")).toBeNull();
    expect(normalizeArPhone("123")).toBeNull();
    expect(normalizeArPhone("1234567890123456")).toBeNull();
    expect(normalizeArPhone("351 98 123456")).toBeNull();
  });
});

describe("plantillas", () => {
  it("reemplaza variables conocidas y deja las desconocidas", () => {
    expect(
      renderTemplate("Hola {cliente}, {fecha} {hora} {x}", {
        cliente: "Ana",
        fecha: "hoy",
        hora: "10:00",
      }),
    ).toBe("Hola Ana, hoy 10:00 {x}");
  });
  it("reemplaza todas las ocurrencias", () => {
    expect(renderTemplate("{cliente} {cliente}", { cliente: "A" })).toBe("A A");
  });
  it("variable vacía se reemplaza por vacío", () => {
    expect(renderTemplate("[{precio}]", { precio: "" })).toBe("[]");
  });
  it("buildWhatsAppLink codifica el texto", () => {
    const url = buildWhatsAppLink("11 1234-5678", "Hola {cliente}! ¿Venís?", { cliente: "Ana" });
    expect(url).toBe(`https://wa.me/5491112345678?text=${encodeURIComponent("Hola Ana! ¿Venís?")}`);
  });
  it("sin teléfono válido -> null", () => {
    expect(buildWhatsAppLink(null, "x", {})).toBeNull();
    expect(buildWhatsAppLink("12", "x", {})).toBeNull();
  });
});

describe("plantilla wa_deuda", () => {
  it("el default usa {cliente} y {monto} y arma el link con la deuda", () => {
    expect(DEFAULT_WA_TEMPLATES.wa_deuda).toContain("{monto}");
    const link = buildWhatsAppLink("11 2345-6789", DEFAULT_WA_TEMPLATES.wa_deuda, {
      cliente: "Ana",
      monto: "$ 12.500",
    })!;
    expect(link).toMatch(/^https:\/\/wa\.me\/5491123456789\?text=/);
    const text = decodeURIComponent(link.split("text=")[1]);
    expect(text).toContain("Hola Ana!");
    expect(text).toContain("$ 12.500");
  });
});
