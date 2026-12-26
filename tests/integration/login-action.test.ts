import bcrypt from "bcryptjs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, writeTx } from "@/server/db";
import { MAX_FAILURES, THROTTLE_MESSAGE } from "@/server/login-throttle";
import * as throttle from "@/server/login-throttle";
import { resetUserPassword } from "@/server/users";
import { seedTestDb } from "../helpers/fixtures";

const state = vi.hoisted(() => ({ ip: "1.1.1.1" }));
const startSession = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": state.ip }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("@/server/session", () => ({ startSession, endSession: vi.fn() }));

const { loginAction } = await import("@/app/login/actions");

async function login(username: string, password: string) {
  const form = new FormData();
  form.set("username", username);
  form.set("password", password);
  try {
    return (await loginAction({}, form)).error;
  } catch (e) {
    return (e as Error).message;
  }
}
const OK = "REDIRECT /";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
beforeAll(async () => {
  ctx = await seedTestDb();
});
beforeEach(async () => {
  await db.loginThrottle.deleteMany();
  startSession.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("loginAction", () => {
  it("de 20 intentos simultáneos sólo compara la contraseña 5 veces", async () => {
    const compare = vi.spyOn(bcrypt, "compare");
    const r = await Promise.all(Array.from({ length: 20 }, (_, i) => login("admin", `mala-${i}`)));
    expect(compare).toHaveBeenCalledTimes(MAX_FAILURES);
    expect(r.filter((m) => m === THROTTLE_MESSAGE).length).toBeGreaterThanOrEqual(15);
    expect(await login("admin", "admin123")).toBe(THROTTLE_MESSAGE);
    expect(startSession).not.toHaveBeenCalled();
  });

  it("con 4 fallos la contraseña correcta entra y el contador de esa IP vuelve a cero", async () => {
    for (let i = 0; i < 4; i++) expect(await login("admin", "mala")).toMatch(/incorrectos/);
    expect(await login("admin", "admin123")).toBe(OK);
    expect(startSession).toHaveBeenCalledTimes(1);
    const rows = await db.loginThrottle.findMany();
    // Los 4 fallos siguen contando sólo en el tope por usuario.
    expect(rows.map((r) => [r.key, JSON.parse(r.failures).length])).toEqual([["usuario:admin", 4]]);
  });

  it("una falla del sistema no gasta intentos ni deja afuera a nadie", async () => {
    const compare = vi.spyOn(bcrypt, "compare");
    for (let i = 0; i < MAX_FAILURES + 1; i++) {
      compare.mockImplementationOnce(() => Promise.reject(new Error("base caída")));
      expect(await login("admin", "admin123")).toBe("base caída");
    }
    expect(await login("admin", "admin123")).toBe(OK);
  });

  it("si no se puede actualizar el contador, la contraseña correcta entra igual", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(throttle, "recordLoginSuccess").mockRejectedValueOnce(new Error("sin candado"));
    expect(await login("admin", "admin123")).toBe(OK);
  });

  it("restablecer la contraseña levanta el bloqueo", async () => {
    for (let i = 0; i < MAX_FAILURES; i++) await login("recepcion", "mala");
    expect(await login("recepcion", "recepcion123")).toBe(THROTTLE_MESSAGE);
    await resetUserPassword(ctx.admin, ctx.recep.id, "mate-y-bizcochos");
    expect(await login("recepcion", "mate-y-bizcochos")).toBe(OK);
  });

  it("no espera a las escrituras de reservas y cobros", async () => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let locked = () => {};
    const taken = new Promise<void>((r) => (locked = r));
    const slow = writeTx(async () => {
      locked();
      await held;
    });
    await taken;
    expect(await login("admin", "mala")).toMatch(/incorrectos/);
    release();
    await slow;
  });

  it("rechaza usuarios larguísimos o con caracteres de control sin tocar la base", async () => {
    expect(await login("a".repeat(6000), "x")).toMatch(/incorrectos/);
    expect(await login("ad\u0000min", "x")).toMatch(/incorrectos/);
    expect(await db.loginThrottle.count()).toBe(0);
  });
});
