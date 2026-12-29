import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuthWithRol } from "@/lib/supabase/tenant-api";
import { successResponse, errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { esRolAdminEmpresaOGlobal } from "@/lib/auth/rol-empresa";

export const dynamic = "force-dynamic";

export type SorteoAgotadoAviso = {
  id: string;
  nombre: string;
  vendidas: number;
  max: number;
  recaudado: number;
  ordenes: number;
  /** Hora de la última venta (cuando se completó el cupo). */
  agotado_at: string | null;
};

/**
 * GET /api/sorteos/aviso-agotado
 *
 * Sorteos que vendieron todo su cupo (total_boletos_vendidos >= max_boletos) en los últimos 30
 * días, salvo que ya haya un sorteo activo más nuevo, con lo recaudado y la cantidad de órdenes.
 * Alimenta el aviso "¡Sorteo agotado!" que ve el administrador en cualquier pantalla del ERP. Para quien no es admin devuelve una lista vacía.
 */
export async function GET(request: NextRequest) {
  try {
    const ctx = await getTenantSupabaseFromAuthWithRol(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    if (!esRolAdminEmpresaOGlobal(ctx.auth.rol)) return NextResponse.json(successResponse([]));

    const pool = getChatPostgresPool();
    if (!pool) return NextResponse.json(successResponse([]));
    const empresaId = ctx.auth.empresa_id;
    const schema = await fetchDataSchemaForEmpresaId(empresaId);
    const tS = quoteSchemaTable(schema, "sorteos");
    const tE = quoteSchemaTable(schema, "sorteo_entradas");

    const r = await pool.query<{
      id: string;
      nombre: string;
      vendidas: string;
      max: string;
      recaudado: string | null;
      ordenes: string;
      agotado_at: string | null;
    }>(
      `SELECT s.id::text, s.nombre, s.total_boletos_vendidos::text AS vendidas, s.max_boletos::text AS max,
              COALESCE(e.recaudado, 0)::text AS recaudado, COALESCE(e.ordenes, 0)::text AS ordenes,
              e.ultima::text AS agotado_at
         FROM ${tS} s
         LEFT JOIN LATERAL (
              SELECT SUM(x.monto_total) AS recaudado, COUNT(*) AS ordenes, MAX(x.created_at) AS ultima
                FROM ${tE} x
               WHERE x.sorteo_id = s.id
                 AND COALESCE(x.estado_pago, '') NOT IN ('rechazado', 'anulado')
         ) e ON true
        WHERE s.empresa_id = $1::uuid
          AND s.max_boletos > 0
          AND s.total_boletos_vendidos >= s.max_boletos
          AND s.updated_at > now() - interval '30 days'
          AND NOT EXISTS (
                SELECT 1 FROM ${tS} n
                 WHERE n.empresa_id = s.empresa_id
                   AND n.estado = 'activo'
                   AND n.created_at > s.created_at
          )
        ORDER BY s.updated_at DESC
        LIMIT 3`,
      [empresaId]
    );

    const data: SorteoAgotadoAviso[] = r.rows.map((x) => ({
      id: x.id,
      nombre: x.nombre,
      vendidas: Number(x.vendidas) || 0,
      max: Number(x.max) || 0,
      recaudado: Number(x.recaudado) || 0,
      ordenes: Number(x.ordenes) || 0,
      agotado_at: x.agotado_at,
    }));
    return NextResponse.json(successResponse(data));
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Error";
    return NextResponse.json(errorResponse(msg), { status: 500 });
  }
}
