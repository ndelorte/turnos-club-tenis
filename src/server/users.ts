import { z } from "zod";
import { ROLES } from "@/domain/types";
import { db, writeTx } from "./db";
import { assertAdmin, assertPasswordAllowed, hashPassword, type SessionUser } from "./auth";
import { audit } from "./audit";
import { clearLoginAttempts } from "./login-throttle";
import { AppError, notFound, validation } from "./errors";

const createSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, "El usuario debe tener al menos 3 caracteres.")
    .regex(/^[a-z0-9._-]+$/, "El usuario sólo admite letras, números, punto, guión y guión bajo."),
  name: z.string().trim().min(1, "Ingresá el nombre."),
  password: z.string(), // la valida assertPasswordAllowed
  role: z.enum(ROLES),
});

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw validation(r.error.issues[0]?.message ?? "Datos inválidos.");
  return r.data;
}

export async function listUsers(actor: SessionUser) {
  assertAdmin(actor);
  return db.user.findMany({
    orderBy: { username: "asc" },
    select: {
      id: true,
      username: true,
      name: true,
      role: true,
      active: true,
      mustChangePassword: true,
    },
  });
}

export async function createUser(actor: SessionUser, input: unknown) {
  assertAdmin(actor);
  const data = parse(createSchema, input);
  assertPasswordAllowed(data.password, data.username);
  if (await db.user.findUnique({ where: { username: data.username } })) {
    throw new AppError("CONFLICT", "Ya existe un usuario con ese nombre.");
  }
  return writeTx(async (tx) => {
    const user = await tx.user.create({
      data: {
        username: data.username,
        name: data.name,
        role: data.role,
        passwordHash: await hashPassword(data.password),
        mustChangePassword: true,
      },
    });
    await audit(tx, actor.id, "USER_CREATE", "User", user.id, {
      username: user.username,
      role: user.role,
    });
    return { id: user.id, username: user.username };
  });
}

const updateSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).optional(),
  role: z.enum(ROLES).optional(),
  active: z.boolean().optional(),
});

export async function updateUser(actor: SessionUser, input: unknown) {
  assertAdmin(actor);
  const { id, ...patch } = parse(updateSchema, input);
  const user = await db.user.findUnique({ where: { id } });
  if (!user) throw notFound("El usuario");
  if (id === actor.id && (patch.active === false || (patch.role && patch.role !== "ADMIN"))) {
    throw validation("No podés desactivarte ni quitarte el rol de administrador.");
  }
  await writeTx(async (tx) => {
    await tx.user.update({ where: { id }, data: patch });
    await audit(tx, actor.id, "USER_UPDATE", "User", id, patch);
  });
}

export async function resetUserPassword(actor: SessionUser, userId: string, newPassword: string) {
  assertAdmin(actor);
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound("El usuario");
  assertPasswordAllowed(newPassword, user.username);
  await writeTx(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { passwordHash: await hashPassword(newPassword), mustChangePassword: true },
    });
    await audit(tx, actor.id, "USER_PASSWORD_RESET", "User", userId);
  });
  // La contraseña ya cambió: si esto falla, el bloqueo vence solo en unos minutos.
  await clearLoginAttempts(user.username).catch((e) => console.error("clearLoginAttempts", e));
}
