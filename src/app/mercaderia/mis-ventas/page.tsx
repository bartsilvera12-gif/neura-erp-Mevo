import { redirect } from "next/navigation";
import { getVentaConItems, listVentas } from "@/lib/mercaderia/server-queries";
import { getMercRole } from "@/lib/mercaderia/roles";
import type { MercVenta, MercVentaItem } from "@/lib/mercaderia/types";
import MisVentasClient from "./MisVentasClient";

type Sp = Record<string, string | string[] | undefined>;

function pick(sp: Sp, k: string): string | undefined {
  const v = sp[k];
  if (typeof v === "string") return v.trim() || undefined;
  if (Array.isArray(v) && v[0]) return String(v[0]).trim() || undefined;
  return undefined;
}

function fechaValida(s: string | undefined): string | null {
  return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

export default async function MisVentasPage({
  searchParams,
}: {
  searchParams?: Sp | Promise<Sp>;
}) {
  const role = await getMercRole();
  if (role.mode === "none") redirect("/");
  if (role.mode === "admin") redirect("/mercaderia/ventas");

  const sp = await Promise.resolve(searchParams ?? {});
  const desde = fechaValida(pick(sp, "desde"));
  const hasta = fechaValida(pick(sp, "hasta"));
  const tipoRaw = pick(sp, "tipo");
  const tipo = tipoRaw === "simple" || tipoRaw === "combo" ? tipoRaw : null;
  const anulRaw = pick(sp, "anuladas");
  const anuladas: "excluir" | "solo_anuladas" | "incluir" =
    anulRaw === "solo_anuladas" || anulRaw === "excluir" ? anulRaw : "incluir";

  // El vendedor siempre es el del usuario logueado (no se acepta por URL).
  const ventas = await listVentas({
    vendedorId: role.vendedor.id,
    desde,
    hasta,
    tipo,
    anuladas,
    limit: 500,
  });
  const itemsPorVenta = await cargarItems(ventas);

  return (
    <MisVentasClient
      ventas={ventas}
      itemsPorVenta={itemsPorVenta}
      filtros={{ desde, hasta, tipo, anuladas }}
    />
  );
}

async function cargarItems(ventas: MercVenta[]): Promise<Record<string, MercVentaItem[]>> {
  const out: Record<string, MercVentaItem[]> = {};
  const ids = ventas.slice(0, 50).map((v) => v.id);
  await Promise.all(
    ids.map(async (id) => {
      const r = await getVentaConItems(id);
      if (r) out[id] = r.items;
    })
  );
  return out;
}
