import { redirect } from "next/navigation";
import { getVentaConItems, listVentas, totalesVentas } from "@/lib/mercaderia/server-queries";
import { getMercRole } from "@/lib/mercaderia/roles";
import type { MercVenta, MercVentaItem } from "@/lib/mercaderia/types";
import MisVentasClient from "./MisVentasClient";

type Sp = Record<string, string | string[] | undefined>;

function un(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

function fechaValida(v: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

export default async function MisVentasPage({
  searchParams,
}: {
  searchParams?: Sp | Promise<Sp>;
}) {
  const sp = await Promise.resolve(searchParams ?? {});
  const desde = fechaValida(un(sp.desde));
  const hasta = fechaValida(un(sp.hasta));
  const tipoRaw = un(sp.tipo);
  const tipo = tipoRaw === "simple" || tipoRaw === "combo" ? tipoRaw : null;
  const anRaw = un(sp.anuladas);
  const anuladas: "excluir" | "solo_anuladas" | "incluir" =
    anRaw === "excluir" || anRaw === "solo_anuladas" ? anRaw : "incluir";
  const role = await getMercRole();
  if (role.mode === "none") redirect("/");
  if (role.mode === "admin") redirect("/mercaderia/ventas");

  const [ventas, totales] = await Promise.all([
    listVentas({
      vendedorId: role.vendedor.id,
      desde,
      hasta,
      tipo,
      anuladas,
      limit: 500,
    }),
    totalesVentas({ vendedorId: role.vendedor.id, desde, hasta, tipo, anuladas }),
  ]);
  const itemsPorVenta = await cargarItems(ventas);

  return (
    <MisVentasClient
      ventas={ventas}
      totales={totales}
      itemsPorVenta={itemsPorVenta}
      filtros={{ desde: desde ?? "", hasta: hasta ?? "", tipo: tipo ?? "", anuladas }}
    />
  );
}

async function cargarItems(ventas: MercVenta[]): Promise<Record<string, MercVentaItem[]>> {
  const out: Record<string, MercVentaItem[]> = {};
  const ids = ventas.slice(0, 100).map((v) => v.id);
  await Promise.all(
    ids.map(async (id) => {
      const r = await getVentaConItems(id);
      if (r) out[id] = r.items;
    })
  );
  return out;
}
