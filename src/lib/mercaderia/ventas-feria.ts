import "server-only";

import {
  getChatPostgresPool,
  getChatPostgresConnectionString,
  quoteSchemaTable,
} from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { getEmpresaIdForCurrentUserServer } from "@/lib/supabase/empresa-data-server";

/**
 * Productos vendidos en feria (merc_ventas.origen = 'feria'), cruzando con
 * merc_ventas_items. El monto por producto reparte el monto real de la venta
 * en proporción al precio de lista de cada ítem.
 */

export type FeriaItemRow = {
  venta_id: string;
  fecha: string;
  vendedor_id: string;
  vendedor: string;
  producto: string;
  cantidad: number;
  monto: number;
  comision_normal: number;
};

export type FeriaProductoRow = { producto: string; cantidad: number; monto: number; comision_normal: number };
export type FeriaVendedorRow = {
  vendedor_id: string;
  vendedor: string;
  ventas: number;
  cantidad: number;
  monto: number;
  comision_normal: number;
};

export type VentasFeriaResult = {
  items: FeriaItemRow[];
  porProducto: FeriaProductoRow[];
  porVendedor: FeriaVendedorRow[];
  totalCantidad: number;
  totalMonto: number;
  totalVentas: number;
  error: string | null;
};

export async function fetchVentasFeria(opts: {
  desde?: string | null;
  hasta?: string | null;
  vendedorId?: string | null;
}): Promise<VentasFeriaResult> {
  const base: VentasFeriaResult = {
    items: [],
    porProducto: [],
    porVendedor: [],
    totalCantidad: 0,
    totalMonto: 0,
    totalVentas: 0,
    error: null,
  };
  const empresaId = await getEmpresaIdForCurrentUserServer();
  if (!empresaId) return { ...base, error: "Sin sesión o empresa." };
  if (!getChatPostgresConnectionString()) return { ...base, error: "Sin conexión directa a la base." };
  const pool = getChatPostgresPool();
  if (!pool) return { ...base, error: "Pool de base de datos no disponible." };

  const sch = assertAllowedChatDataSchema(await fetchDataSchemaForEmpresaId(empresaId));
  const tV = quoteSchemaTable(sch, "merc_ventas");
  const tI = quoteSchemaTable(sch, "merc_ventas_items");
  const tP = quoteSchemaTable(sch, "merc_productos");
  const tVend = quoteSchemaTable(sch, "merc_vendedores");

  const params: unknown[] = [empresaId];
  let cond = "";
  if (opts.desde && /^\d{4}-\d{2}-\d{2}$/.test(opts.desde)) {
    params.push(opts.desde);
    cond += ` AND ve.fecha >= $${params.length}::date`;
  }
  if (opts.hasta && /^\d{4}-\d{2}-\d{2}$/.test(opts.hasta)) {
    params.push(opts.hasta);
    cond += ` AND ve.fecha <= $${params.length}::date`;
  }
  if (opts.vendedorId && /^[0-9a-f-]{36}$/i.test(opts.vendedorId)) {
    params.push(opts.vendedorId);
    cond += ` AND ve.vendedor_id = $${params.length}::uuid`;
  }

  const sql = `
    SELECT ve.id AS venta_id, ve.fecha::text AS fecha, v.id AS vendedor_id, v.nombre AS vendedor,
           p.nombre AS producto, it.cantidad::int AS cantidad,
           CASE WHEN SUM(it.cantidad * p.precio_unitario) OVER (PARTITION BY ve.id) > 0
                THEN ve.monto_total_real * (it.cantidad * p.precio_unitario)
                     / SUM(it.cantidad * p.precio_unitario) OVER (PARTITION BY ve.id)
                ELSE ve.monto_total_real / NULLIF(count(*) OVER (PARTITION BY ve.id), 0)
           END::numeric AS monto,
           (it.cantidad * it.comision_unitaria_snapshot)::numeric AS comision_normal
    FROM ${tV} ve
    JOIN ${tI} it ON it.venta_id = ve.id AND it.empresa_id = ve.empresa_id
    JOIN ${tP} p ON p.id = it.producto_id
    JOIN ${tVend} v ON v.id = ve.vendedor_id AND v.empresa_id = ve.empresa_id
    WHERE ve.empresa_id = $1::uuid AND ve.anulada IS NOT TRUE AND ve.origen = 'feria' ${cond}
    ORDER BY ve.fecha DESC, ve.created_at DESC, p.nombre
    LIMIT 5000
  `;

  try {
    const res = await pool.query(sql, params);
    const items: FeriaItemRow[] = (res.rows as Record<string, unknown>[]).map((r) => ({
      venta_id: String(r.venta_id),
      fecha: String(r.fecha),
      vendedor_id: String(r.vendedor_id),
      vendedor: String(r.vendedor ?? ""),
      producto: String(r.producto ?? ""),
      cantidad: Number(r.cantidad) || 0,
      monto: Math.round(Number(r.monto) || 0),
      comision_normal: Math.round(Number(r.comision_normal) || 0),
    }));

    const prod = new Map<string, FeriaProductoRow>();
    const vend = new Map<string, FeriaVendedorRow & { set: Set<string> }>();
    for (const i of items) {
      const p = prod.get(i.producto) ?? { producto: i.producto, cantidad: 0, monto: 0, comision_normal: 0 };
      p.cantidad += i.cantidad;
      p.monto += i.monto;
      p.comision_normal += i.comision_normal;
      prod.set(i.producto, p);
      const v =
        vend.get(i.vendedor_id) ??
        { vendedor_id: i.vendedor_id, vendedor: i.vendedor, ventas: 0, cantidad: 0, monto: 0, comision_normal: 0, set: new Set<string>() };
      v.set.add(i.venta_id);
      v.cantidad += i.cantidad;
      v.monto += i.monto;
      v.comision_normal += i.comision_normal;
      vend.set(i.vendedor_id, v);
    }
    const porVendedor = [...vend.values()]
      .map(({ set, ...rest }) => ({ ...rest, ventas: set.size }))
      .sort((a, b) => b.monto - a.monto);
    const porProducto = [...prod.values()].sort((a, b) => b.cantidad - a.cantidad);
    return {
      items,
      porProducto,
      porVendedor,
      totalCantidad: items.reduce((s, i) => s + i.cantidad, 0),
      totalMonto: items.reduce((s, i) => s + i.monto, 0),
      totalVentas: new Set(items.map((i) => i.venta_id)).size,
      error: null,
    };
  } catch (e) {
    console.error("[mercaderia][ventas-feria]", e instanceof Error ? e.message.slice(0, 300) : e);
    return { ...base, error: "No se pudo generar el reporte. Intentá de nuevo." };
  }
}
