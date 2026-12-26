import { NextResponse, type NextRequest } from "next/server";
import { unsealData } from "iron-session";

const COOKIE = "ot_session";

/** Protege todo salvo /login y los crons. La validación fina (usuario activo, rol) se hace en el servidor. */
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname === "/login") return NextResponse.next();
  // Crons de Vercel: se autentican con CRON_SECRET en la propia ruta, no con la sesión.
  if (pathname.startsWith("/api/cron/")) return NextResponse.next();

  const cookie = req.cookies.get(COOKIE)?.value;
  let valid = false;
  if (cookie && process.env.SESSION_SECRET) {
    try {
      const data = await unsealData<{ userId?: string }>(cookie, {
        password: process.env.SESSION_SECRET,
      });
      valid = !!data.userId;
    } catch {
      valid = false;
    }
  }
  if (!valid) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
