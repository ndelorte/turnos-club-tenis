import { describe, expect, it } from "vitest";
import { db } from "@/server/db";
import {
  BLOCK_MS,
  MAX_FAILURES,
  MAX_USER_FAILURES,
  WINDOW_MS,
  loginBlockedFor,
  loginKey,
  clearLoginAttempts,
  recordLoginSuccess,
  releaseLoginAttempt,
  reserveLoginAttempt,
  userKey,
} from "@/server/login-throttle";

const T0 = 1_800_000_000_000;

/** Intento fallido: se reserva y no se confirma. */
const fail = (user: string, ip: string, now = T0) => reserveLoginAttempt(user, ip, now);

describe("límite de intentos de login (persistente)", () => {
  it("las claves normalizan el usuario", () => {
    expect(loginKey(" ADMIN ", "ip")).toBe("admin|ip");
    expect(userKey(" ADMIN ")).toBe("usuario:admin");
  });

  it("permite 5 intentos en la ventana, bloquea el 6° y se libera a los 5 minutos", async () => {
    for (let i = 0; i < 4; i++) {
      expect(await fail("a", "1", T0 + i * 1000)).toMatchObject({ allowed: true, last: false });
    }
    expect(await fail("a", "1", T0 + 4000)).toMatchObject({ allowed: true, last: true });
    const k = loginKey("a", "1");
    expect(await loginBlockedFor(k, T0 + 4000)).toBeGreaterThan(BLOCK_MS - 10);
    expect((await fail("a", "1", T0 + 4000 + BLOCK_MS - 1)).allowed).toBe(false);
    // tras el bloqueo vuelve a empezar de cero
    expect(await fail("a", "1", T0 + 4000 + BLOCK_MS + 1)).toMatchObject({
      allowed: true,
      last: false,
    });
  });

  it("insistir durante el bloqueo no lo alarga", async () => {
    for (let i = 0; i < MAX_FAILURES; i++) await fail("insiste", "1");
    const before = await loginBlockedFor(loginKey("insiste", "1"), T0);
    await fail("insiste", "1", T0 + 1000);
    expect(await loginBlockedFor(loginKey("insiste", "1"), T0)).toBe(before);
  });

  it("los intentos fuera de la ventana de 10 min no cuentan", async () => {
    for (let i = 0; i < 4; i++) await fail("b", "1");
    expect(await fail("b", "1", T0 + WINDOW_MS + 1)).toMatchObject({ allowed: true, last: false });
  });

  it("un login exitoso reinicia el contador, también si fue el último intento permitido", async () => {
    for (let i = 0; i < 4; i++) await fail("c", "1");
    const ok = await reserveLoginAttempt("c", "1", T0 + 1);
    expect(ok).toMatchObject({ allowed: true, last: true });
    await recordLoginSuccess("c", "1", ok.at);
    expect(await fail("c", "1", T0 + 2)).toMatchObject({ allowed: true, last: false });
  });

  it("5 fallos desde una IP no bloquean otra IP ni a otro usuario", async () => {
    for (let i = 0; i < MAX_FAILURES; i++) await fail("Admin ", "1.2.3.4");
    expect((await fail("admin", "1.2.3.4")).allowed).toBe(false);
    expect((await fail("admin", "9.9.9.9")).allowed).toBe(true);
    expect((await fail("otro", "1.2.3.4")).allowed).toBe(true);
  });

  it("cambiar de IP no evita el tope por usuario", async () => {
    for (let i = 0; i < MAX_USER_FAILURES; i++) {
      expect((await fail("rotado", `10.0.0.${i}`)).allowed).toBe(true);
    }
    expect((await fail("rotado", "10.0.1.1")).allowed).toBe(false);
    expect((await fail("rotado", "10.0.1.1", T0 + BLOCK_MS + 1)).allowed).toBe(true);
  });

  it("un ingreso correcto descuenta un solo intento del tope por usuario", async () => {
    for (let i = 0; i < 10; i++) await fail("mixto", `10.0.0.${i}`);
    const ok = await reserveLoginAttempt("mixto", "192.168.0.1", T0 + 1);
    await recordLoginSuccess("mixto", "192.168.0.1", ok.at);
    const row = await db.loginThrottle.findUniqueOrThrow({ where: { key: userKey("mixto") } });
    expect(JSON.parse(row.failures)).toHaveLength(10);
  });

  it("un intento que falló por el sistema no cuenta en ningún tope", async () => {
    for (let i = 0; i < 8; i++) {
      const a = await reserveLoginAttempt("sistema", "1", T0 + i);
      expect(a.allowed).toBe(true);
      await releaseLoginAttempt("sistema", "1", a.at);
    }
    expect(await db.loginThrottle.count({ where: { key: { contains: "sistema" } } })).toBe(0);
  });

  it("levantar los bloqueos de un usuario no toca a otro parecido", async () => {
    for (const u of ["ana_b", "ana.b", "ana_bel"])
      for (let i = 0; i < MAX_FAILURES; i++) await fail(u, "1");
    await clearLoginAttempts("ana_b");
    expect((await fail("ana_b", "1")).allowed).toBe(true);
    expect((await fail("ana.b", "1")).allowed).toBe(false);
    expect((await fail("ana_bel", "1")).allowed).toBe(false);
  });

  it("poda filas viejas sin perder bloqueos vigentes", async () => {
    const vieja = loginKey("vieja", "1");
    await fail("vieja", "1");
    await db.loginThrottle.update({
      where: { key: vieja },
      data: { updatedAt: new Date(T0 - WINDOW_MS - BLOCK_MS - 60_000) },
    });
    for (let i = 0; i < MAX_FAILURES; i++) await fail("vigente", "1");
    await fail("nuevo", "1"); // dispara la poda
    expect(await db.loginThrottle.findUnique({ where: { key: vieja } })).toBeNull();
    expect((await fail("vigente", "1")).allowed).toBe(false);
  });

  it("ráfaga desde una IP: de 20 intentos simultáneos sólo se evalúan 5", async () => {
    const r = await Promise.all(Array.from({ length: 20 }, () => fail("rafaga", "1")));
    expect(r.filter((a) => a.allowed)).toHaveLength(MAX_FAILURES);
  });

  it("ráfaga de 40 intentos desde IP distintas: sólo se evalúan 30", async () => {
    const r = [];
    // De a 20: con la base lejos, 40 transacciones juntas agotan la espera del pool de conexiones.
    for (const from of [0, 20])
      r.push(
        ...(await Promise.all(
          Array.from({ length: 20 }, (_, i) => fail("rafaga2", `ip${from + i}`)),
        )),
      );
    expect(r.filter((a) => a.allowed)).toHaveLength(MAX_USER_FAILURES);
  });
});
