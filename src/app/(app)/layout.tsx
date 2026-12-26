import { AppNav } from "@/components/app-nav";
import { InitialPasswordBanner } from "@/components/initial-password-banner";
import { mustChangePassword } from "@/server/auth";
import { requirePageUser } from "@/server/session";
import { MethodsProvider } from "@/components/methods-context";
import { getEnabledMethods, getSetting } from "@/server/settings";
import { unreadNotificationCount } from "@/server/notifications";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePageUser();
  const [mustChange, clubName, methods, unread] = await Promise.all([
    mustChangePassword(user.id),
    getSetting("club_name"),
    getEnabledMethods(),
    unreadNotificationCount(user),
  ]);
  return (
    <div className="min-h-dvh">
      <div className="print:hidden">
        <AppNav role={user.role} userName={user.name} clubName={clubName} unread={unread} />
        {mustChange && <InitialPasswordBanner userId={user.id} />}
      </div>
      <main className="mx-auto max-w-[1600px] p-3 pb-[calc(var(--bottom-nav-h)+1.5rem+env(safe-area-inset-bottom))] sm:p-4">
        <MethodsProvider methods={methods}>{children}</MethodsProvider>
      </main>
    </div>
  );
}
