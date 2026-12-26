import bcrypt from "bcryptjs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import {
  assertAdmin,
  assertRole,
  authenticate,
  changeOwnPassword,
  loadSessionUser,
} from "@/server/auth";
import { createUser, listUsers, resetUserPassword, updateUser } from "@/server/users";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
beforeAll(async () => {
  ctx = await seedTestDb();
});

async function code(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppError) return `${e.code}:${e.status}`;
    throw e;
  }
  return "OK";
}

describe("login", () => {
  it("credenciales correctas", async () => {
    const u = await authenticate("admin", "admin123");
    expect(u).toMatchObject({ username: "admin", role: "ADMIN" });
    expect(u).not.toHaveProperty("passwordHash");
  });
  it("usuario insensible a mayúsculas/espacios", async () => {
    expect((await authenticate("  ADMIN ", "admin123")).username).toBe("admin");
  });
  it("contraseña incorrecta", async () => {
    expect(await code(authenticate("admin", "mala"))).toBe("INVALID_CREDENTIALS:401");
  });
  it("usuario inexistente da el mismo error", async () => {
    expect(await code(authenticate("nadie", "x"))).toBe("INVALID_CREDENTIALS:401");
  });
  it("con un usuario inexistente también compara un hash, para no delatarlo por el tiempo", async () => {
    const compare = vi.spyOn(bcrypt, "compare");
    await code(authenticate("nadie", "x"));
    expect(compare).toHaveBeenCalledTimes(1);
    compare.mockRestore();
  });
  it("usuario inactivo no entra", async () => {
    await db.user.update({ where: { username: "recepcion" }, data: { active: false } });
    expect(await code(authenticate("recepcion", "recepcion123"))).toBe("INVALID_CREDENTIALS:401");
    expect(await loadSessionUser(ctx.recep.id)).toBeNull();
    await db.user.update({ where: { username: "recepcion" }, data: { active: true } });
    expect((await authenticate("recepcion", "recepcion123")).role).toBe("RECEPCION");
  });
  it("loadSessionUser devuelve el rol vigente", async () => {
    expect(await loadSessionUser(ctx.admin.id)).toMatchObject({ role: "ADMIN" });
  });
});

describe("roles en el servidor", () => {
  it("assertRole / assertAdmin", () => {
    expect(assertAdmin(ctx.admin).role).toBe("ADMIN");
    expect(() => assertAdmin(ctx.recep)).toThrowError(/permiso/);
    expect(() => assertRole(null, "ADMIN")).toThrowError(/sesión/);
    expect(assertRole(ctx.recep, "ADMIN", "RECEPCION").role).toBe("RECEPCION");
  });
  it("RECEPCION recibe 403 en acciones de ADMIN (usuarios)", async () => {
    expect(await code(listUsers(ctx.recep))).toBe("FORBIDDEN:403");
    expect(
      await code(
        createUser(ctx.recep, {
          username: "x1x",
          name: "X",
          password: "clave-larga-1",
          role: "ADMIN",
        }),
      ),
    ).toBe("FORBIDDEN:403");
    expect(await code(updateUser(ctx.recep, { id: ctx.admin.id, active: false }))).toBe(
      "FORBIDDEN:403",
    );
    expect(await code(resetUserPassword(ctx.recep, ctx.admin.id, "clave-larga-1"))).toBe(
      "FORBIDDEN:403",
    );
    expect(await db.user.count({ where: { username: "x1x" } })).toBe(0);
  });
  it("sin sesión -> 401", async () => {
    expect(await code(listUsers(null as never))).toBe("UNAUTHENTICATED:401");
  });
});

describe("gestión de usuarios (ADMIN)", () => {
  it("crea usuario con contraseña a cambiar y deja AuditLog", async () => {
    const r = await createUser(ctx.admin, {
      username: "Maria",
      name: "María",
      password: "clave-inicial-5",
      role: "RECEPCION",
    });
    const u = await db.user.findUniqueOrThrow({ where: { id: r.id } });
    expect(u.username).toBe("maria");
    expect(u.mustChangePassword).toBe(true);
    expect(u.passwordHash).not.toBe("clave-inicial-5");
    expect(await db.auditLog.count({ where: { action: "USER_CREATE", entityId: r.id } })).toBe(1);
    expect((await authenticate("maria", "clave-inicial-5")).name).toBe("María");
  });
  it("rechaza duplicados y datos inválidos", async () => {
    expect(
      await code(
        createUser(ctx.admin, {
          username: "admin",
          name: "x",
          password: "clave-larga-1",
          role: "ADMIN",
        }),
      ),
    ).toBe("CONFLICT:409");
    expect(
      await code(
        createUser(ctx.admin, {
          username: "ab",
          name: "x",
          password: "clave-larga-1",
          role: "ADMIN",
        }),
      ),
    ).toBe("VALIDATION:400");
    expect(
      await code(
        createUser(ctx.admin, { username: "okuser", name: "x", password: "corta", role: "ADMIN" }),
      ),
    ).toBe("VALIDATION:400");
    expect(
      await code(
        createUser(ctx.admin, {
          username: "okuser",
          name: "x",
          password: "clave-larga-1",
          role: "SUPER",
        }),
      ),
    ).toBe("VALIDATION:400");
  });
  it("rechaza claves de ejemplo, comunes o iguales al usuario en alta, reset y cambio", async () => {
    const alta = (username: string, password: string) =>
      code(createUser(ctx.admin, { username, name: "x", password, role: "RECEPCION" }));
    for (const p of ["recepcion123", "Admin123", "12345678", "mostrador", "Mostradór2026!"]) {
      expect(await alta("mostrador", p), p).toBe("VALIDATION:400");
    }
    expect(await db.user.count({ where: { username: "mostrador" } })).toBe(0);
    expect(await alta("mostrador", "mostrador-de-la-tarde")).toBe("OK");
    expect(await code(resetUserPassword(ctx.admin, ctx.recep.id, "recepcion123"))).toBe(
      "VALIDATION:400",
    );
    expect(await code(changeOwnPassword(ctx.admin, "admin123", "admin1234"))).toBe(
      "VALIDATION:400",
    );
  });
  it("el admin no puede desactivarse ni degradarse", async () => {
    expect(await code(updateUser(ctx.admin, { id: ctx.admin.id, active: false }))).toBe(
      "VALIDATION:400",
    );
    expect(await code(updateUser(ctx.admin, { id: ctx.admin.id, role: "RECEPCION" }))).toBe(
      "VALIDATION:400",
    );
  });
  it("update y reset de contraseña", async () => {
    await updateUser(ctx.admin, { id: ctx.recep.id, name: "Recepción 2" });
    expect((await db.user.findUniqueOrThrow({ where: { id: ctx.recep.id } })).name).toBe(
      "Recepción 2",
    );
    await resetUserPassword(ctx.admin, ctx.recep.id, "nueva-clave-1");
    expect((await authenticate("recepcion", "nueva-clave-1")).id).toBe(ctx.recep.id);
    expect(await code(updateUser(ctx.admin, { id: "nope", name: "x" }))).toBe("NOT_FOUND:404");
    expect(await code(resetUserPassword(ctx.admin, "nope", "clave-larga-1"))).toBe("NOT_FOUND:404");
    expect(await code(resetUserPassword(ctx.admin, ctx.recep.id, "corta"))).toBe("VALIDATION:400");
    expect((await listUsers(ctx.admin)).length).toBeGreaterThanOrEqual(3);
  });
  it("cambio de contraseña propio", async () => {
    expect(await code(changeOwnPassword(ctx.recep, "incorrecta", "otra-clave-9"))).toBe(
      "INVALID_CREDENTIALS:401",
    );
    expect(await code(changeOwnPassword(ctx.recep, "nueva-clave-1", "corta"))).toBe(
      "VALIDATION:400",
    );
    await changeOwnPassword(ctx.recep, "nueva-clave-1", "otra-clave-9");
    const u = await db.user.findUniqueOrThrow({ where: { id: ctx.recep.id } });
    expect(u.mustChangePassword).toBe(false);
    expect((await authenticate("recepcion", "otra-clave-9")).id).toBe(ctx.recep.id);
  });
});

describe("seed", () => {
  it("es idempotente", async () => {
    await seedTestDb();
    expect(await db.court.count()).toBe(4);
    expect(await db.openingHours.count()).toBe(7);
    expect(await db.user.count({ where: { username: "admin" } })).toBe(1);
    const sat = await db.openingHours.findUniqueOrThrow({ where: { weekday: 6 } });
    expect(sat.closeMin).toBe(1200);
    expect(
      (await db.setting.findUniqueOrThrow({ where: { key: "wa_confirmacion" } })).value,
    ).toContain("{cliente}");
  });
});

describe("seed de producción", () => {
  it("crea un único administrador con la contraseña indicada, sin usuarios de ejemplo", async () => {
    const { seedProductionAdmin } = await import("@/server/seed");
    expect(await seedProductionAdmin(db, "dueno-club", "una-clave-larga-y-unica")).toBe(true);
    expect(await seedProductionAdmin(db, "dueno-club", "una-clave-larga-y-unica")).toBe(false);
    const u = await db.user.findUniqueOrThrow({ where: { username: "dueno-club" } });
    expect(u).toMatchObject({ role: "ADMIN", mustChangePassword: true });
    expect(u.passwordHash).not.toContain("una-clave");
  });
  it("rechaza usuarios con espacios, mayúsculas o símbolos (no podrían iniciar sesión)", async () => {
    const { seedProductionAdmin } = await import("@/server/seed");
    for (const bad of [" dueno", "mi usuario", "Dueno", "ab", "dueño"])
      await expect(seedProductionAdmin(db, bad, "una-clave-larga-y-unica")).rejects.toThrow(
        /sin espacios/,
      );
  });
  it("rechaza contraseñas cortas o conocidas", async () => {
    const { seedProductionAdmin } = await import("@/server/seed");
    await expect(seedProductionAdmin(db, "x-admin", "corta")).rejects.toThrow(/12 caracteres/);
    await expect(seedProductionAdmin(db, "x-admin", "admin123")).rejects.toThrow(/12 caracteres/);
    await expect(seedProductionAdmin(db, "x-admin", "administrador")).rejects.toThrow(/adivinar/);
  });
});
