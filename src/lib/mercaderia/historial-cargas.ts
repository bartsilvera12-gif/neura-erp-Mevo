import "server-only";

import { getUserAndEmpresa } from "@/lib/middleware/auth";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";
import { asuncionDateEndExclusiveUtc, asuncionDateStartUtc } from "@/lib/sorteos/kpis-time-bounds";
import { listProductos, listVendedores } from "./server-queries";
import type { MercVendedor } from "./types";

/**
 * Historial de cargas (+) y retiros (−) de mercadería por vendedor,
 * a partir de merc_asignaciones. Solo para administradores.
 */

export type HistorialCargaRow = {
  id: string;
  created_at: string;
  vendedor_id: string;
  vendedor_nombre: string;
  producto_id: string;
  producto_nombre: string;
  cantidad: number;
  costo_unitario: number;
  notas: string | null;
  creado_por_nombre: string;
};

export type HistorialCargasReport = {
  rows: HistorialCargaRow[];
  totalCargado: number;
  totalRetirado: number;
  cantidadMovimientos: number;
  truncado: boolean;
  vendedores: MercVendedor[];
  productos: { id: string; nombre: string }[];
  vendedorNombre: string | null;
};

const MAX_ROWS = 5000;

export async function fetchHistorialCargas(opts: {
  vendedorId?: string | null;
  productoId?: string | null;
  desde?: string | null; // YYYY-MM-DD (Asunción)
  hasta?: string | null; // YYYY-MM-DD (Asunción), inclusive
}): Promise<HistorialCargasReport> {
  const vendedorId = opts.vendedorId?.trim() || null;
  const productoId = opts.productoId?.trim() || null;
  const desde = opts.desde?.trim() ? asuncionDateStartUtc(opts.desde.trim()) : null;
  const hastaExcl = opts.hasta?.trim() ? asuncionDateEndExclusiveUtc(opts.hasta.trim()) : null;

  const [vendedores, productos] = await Promise.all([listVendedores(false), listProductos(false)]);
  const empty: HistorialCargasReport = {
    rows: [],
    totalCargado: 0,
    totalRetirado: 0,
    cantidadMovimientos: 0,
    truncado: false,
    vendedores,
    productos: productos.map((p) => ({ id: p.id, nombre: p.nombre })),
    vendedorNombre: vendedorId ? vendedores.find((v) => v.id === vendedorId)?.nombre ?? null : null,
  };

  const auth = await getUserAndEmpresa(null);
  if (!auth?.empresa_id) return empty;
  const schema = assertAllowedChatDataSchema(await fetchDataSchemaForEmpresaId(auth.empresa_id));
  const pool = getChatPostgresPool();
  if (!pool) throw new Error("Falta SUPABASE_DB_URL/DIRECT_URL para consultar Postgres directo.");

  const tA = quoteSchemaTable(schema, "merc_asignaciones");
  const tV = quoteSchemaTable(schema, "merc_vendedores");
  const tP = quoteSchemaTable(schema, "merc_productos");
  const tU = quoteSchemaTable(schema, "usuarios");

  const conds: string[] = ["a.empresa_id = $1::uuid"];
  const params: unknown[] = [auth.empresa_id];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    conds.push(sql.replace("$N", `$${params.length}`));
  };
  if (vendedorId) add("a.vendedor_id = $N::uuid", vendedorId);
  if (productoId) add("a.producto_id = $N::uuid", productoId);
  if (desde) add("a.created_at >= $N::timestamptz", desde);
  if (hastaExcl) add("a.created_at < $N::timestamptz", hastaExcl);
  params.push(MAX_ROWS + 1);

  const r = await pool.query(
    `select a.id, a.created_at, a.vendedor_id, a.producto_id, a.cantidad,
            a.costo_unitario_snapshot, a.notas,
            v.nombre as vendedor_nombre, p.nombre as producto_nombre,
            coalesce(u.nombre, u.email) as creado_por_nombre
       from ${tA} a
       left join ${tV} v on v.id = a.vendedor_id
       left join ${tP} p on p.id = a.producto_id
       left join ${tU} u on u.auth_user_id = a.creado_por
      where ${conds.join(" and ")}
      order by a.created_at desc
      limit $${params.length}::int`,
    params
  );

  const truncado = r.rows.length > MAX_ROWS;
  const rows: HistorialCargaRow[] = r.rows.slice(0, MAX_ROWS).map((row) => ({
    id: String(row.id),
    created_at: new Date(row.created_at).toISOString(),
    vendedor_id: String(row.vendedor_id),
    vendedor_nombre: String(row.vendedor_nombre ?? "—"),
    producto_id: String(row.producto_id),
    producto_nombre: String(row.producto_nombre ?? "—"),
    cantidad: Number(row.cantidad) || 0,
    costo_unitario: Number(row.costo_unitario_snapshot) || 0,
    notas: row.notas ?? null,
    creado_por_nombre: String(row.creado_por_nombre ?? "—"),
  }));

  let totalCargado = 0;
  let totalRetirado = 0;
  for (const x of rows) {
    if (x.cantidad >= 0) totalCargado += x.cantidad;
    else totalRetirado += -x.cantidad;
  }

  return { ...empty, rows, totalCargado, totalRetirado, cantidadMovimientos: rows.length, truncado };
}

/** "26/11/2026 17:31" en hora de Asunción. */
export function fmtFechaHoraAsuncion(iso: string): string {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat("es-PY", {
    timeZone: "America/Asuncion",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${g("day")}/${g("month")}/${g("year")} ${g("hour")}:${g("minute")}`;
}
