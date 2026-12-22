import { listRendiciones, listVendedores } from "@/lib/mercaderia/server-queries";
import { requireAdminOrRedirect } from "@/lib/mercaderia/guard-admin";
import RendicionesClient from "./RendicionesClient";
import FeriaReport, { type FeriaSp } from "../FeriaReport";

export default async function MercaderiaRendicionesPage({
  searchParams,
}: {
  searchParams?: FeriaSp | Promise<FeriaSp>;
}) {
  await requireAdminOrRedirect();
  const sp = await Promise.resolve(searchParams ?? {});
  const [vendedores, rendiciones] = await Promise.all([
    listVendedores(true),
    listRendiciones({ limit: 200 }),
  ]);
  return (
    <div className="space-y-4">
      <RendicionesClient vendedores={vendedores} rendiciones={rendiciones} />
      <FeriaReport
        sp={sp}
        vendedores={vendedores}
        action="/mercaderia/rendiciones"
        titulo="Ventas de feria (comisión manual)"
      />
    </div>
  );
}
