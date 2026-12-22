import { listVendedores } from "@/lib/mercaderia/server-queries";
import { requireAdminOrRedirect } from "@/lib/mercaderia/guard-admin";
import FeriaReport, { type FeriaSp } from "../FeriaReport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function VentasFeriaPage({ searchParams }: { searchParams?: FeriaSp | Promise<FeriaSp> }) {
  await requireAdminOrRedirect();
  const sp = await Promise.resolve(searchParams ?? {});
  const vendedores = await listVendedores(true);
  return <FeriaReport sp={sp} vendedores={vendedores} action="/mercaderia/ventas-feria" />;
}
