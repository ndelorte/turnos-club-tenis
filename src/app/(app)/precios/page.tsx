import { listPriceList } from "@/server/buffet";
import { requirePageUser } from "@/server/session";
import { CatalogEditor } from "./catalog-editor";
import { PriceList } from "./price-list";

export const metadata = { title: "Precios · Organizador de Turnos" };

export default async function PreciosPage() {
  const user = await requirePageUser();
  const groups = await listPriceList(user);
  const isAdmin = user.role === "ADMIN";
  return (
    <div className="grid gap-4">
      <PriceList groups={groups} canPrint={isAdmin} />
      {isAdmin && <CatalogEditor />}
    </div>
  );
}
