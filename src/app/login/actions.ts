"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { authenticate, type SessionUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import {
  THROTTLE_MESSAGE,
  recordLoginSuccess,
  releaseLoginAttempt,
  reserveLoginAttempt,
} from "@/server/login-throttle";
import { extendHorizon } from "@/server/recurring";
import { endSession, startSession } from "@/server/session";

const schema = z.object({
  username: z
    .string()
    .trim()
    .min(1, "Ingresá el usuario.")
    .max(100, "Usuario o contraseña incorrectos.")
    .regex(/^\P{Cc}*$/u, "Usuario o contraseña incorrectos."),
  password: z.string().min(1, "Ingresá la contraseña."),
});

export interface LoginState {
  error?: string;
}

const logError = (what: string) => (e: unknown) => console.error(what, e);

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = schema.safeParse({
    username: formData.get("username"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "local").split(",")[0].trim();
  const { username, password } = parsed.data;
  const attempt = await reserveLoginAttempt(username, ip);
  if (!attempt.allowed) return { error: THROTTLE_MESSAGE };
  let user: SessionUser;
  try {
    user = await authenticate(username, password);
  } catch (e) {
    if (e instanceof AppError) return { error: attempt.last ? THROTTLE_MESSAGE : e.message };
    // Falló el sistema, no la contraseña: no se le cobra el intento a nadie.
    await releaseLoginAttempt(username, ip, attempt.at).catch(logError("releaseLoginAttempt"));
    throw e;
  }
  // Si el contador no se puede actualizar, quien puso bien la contraseña entra igual.
  await recordLoginSuccess(username, ip, attempt.at).catch(logError("recordLoginSuccess"));
  await startSession(user.id);
  await extendHorizon().catch(logError("extendHorizon"));
  redirect("/");
}

export async function logoutAction() {
  await endSession();
  redirect("/login");
}
