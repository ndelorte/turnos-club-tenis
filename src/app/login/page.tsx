import { LoginForm } from "./login-form";

export const metadata = { title: "Ingresar · Organizador de Turnos" };

export default function LoginPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-6 shadow-sm">
        <h1 className="mb-1 text-2xl font-bold">Organizador de Turnos</h1>
        <p className="mb-6 text-sm text-muted-foreground">Ingresá con tu usuario de staff.</p>
        <LoginForm />
      </div>
    </main>
  );
}
