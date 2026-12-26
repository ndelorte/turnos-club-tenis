import { ROLE_LABELS } from "@/domain/types";
import { requirePageUser } from "@/server/session";
import { PasswordForm } from "./password-form";

export default async function CuentaPage() {
  const user = await requirePageUser();
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-xl font-bold">Mi cuenta</h1>
      <p className="text-sm text-muted-foreground">
        {user.name} · {user.username} · {ROLE_LABELS[user.role]}
      </p>
      <PasswordForm />
    </div>
  );
}
