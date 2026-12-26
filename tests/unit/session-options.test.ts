import { afterEach, describe, expect, it } from "vitest";
import { sessionOptions } from "@/server/session";

const original = { ...process.env };
afterEach(() => {
  process.env = { ...original };
});

describe("opciones de sesión", () => {
  it("la cookie NO es `secure` por defecto (la app corre por HTTP en la red local)", () => {
    process.env.SESSION_SECRET = "x".repeat(32);
    delete process.env.COOKIE_SECURE;
    const o = sessionOptions();
    expect(o.cookieOptions?.secure).toBe(false);
    expect(o.cookieOptions?.httpOnly).toBe(true);
    expect(o.cookieOptions?.sameSite).toBe("lax");
  });
  it("COOKIE_SECURE=true la marca secure (detrás de HTTPS)", () => {
    process.env.SESSION_SECRET = "x".repeat(32);
    process.env.COOKIE_SECURE = "true";
    expect(sessionOptions().cookieOptions?.secure).toBe(true);
  });
  it("exige un SESSION_SECRET de al menos 32 caracteres", () => {
    process.env.SESSION_SECRET = "corta";
    expect(() => sessionOptions()).toThrow(/32/);
    delete process.env.SESSION_SECRET;
    expect(() => sessionOptions()).toThrow(/32/);
  });
});
