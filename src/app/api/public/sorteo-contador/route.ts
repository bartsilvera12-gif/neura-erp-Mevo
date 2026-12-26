import { NextRequest, NextResponse } from "next/server";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { getSingleClientSchemaOrNull } from "@/lib/instance/single-client";
import { SUPABASE_APP_SCHEMA } from "@/lib/supabase/schema";

export const dynamic = "force-dynamic";

/**
 * GET /api/public/sorteo-contador?id=<uuid|activo>
 * Público (sin sesión): para la pantalla "contador en vivo" del Live de TikTok.
 * Solo devuelve nombre, total habilitado y cantidad de números disponibles.
 *
 * Boletas que descuentan: las de órdenes confirmadas y las que ya tienen su
 * comprobante cargado en revisión (ya tienen números asignados). No cuentan
 * las anuladas ni las rechazadas.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  const idRaw = (new URL(request.url).searchParams.get("id") ?? "activo").trim();
  if (idRaw !== "activo" && !UUID_RE.test(idRaw)) {
    return NextResponse.json({ ok: false, error: "id inválido" }, { status: 400 });
  }
  try {
    const pool = getChatPostgresPool();
    if (!pool) {
      return NextResponse.json({ ok: false, error: "Sin conexión a la base" }, { status: 503 });
    }
    const schema = getSingleClientSchemaOrNull() ?? SUPABASE_APP_SCHEMA;
    const tS = quoteSchemaTable(schema, "sorteos");
    const tE = quoteSchemaTable(schema, "sorteo_entradas");

    const sel =
      idRaw === "activo"
        ? await pool.query(
            `SELECT id, nombre, estado, max_boletos, total_boletos_vendidos FROM ${tS}
             ORDER BY (estado = 'activo') DESC, created_at DESC LIMIT 1`
          )
        : await pool.query(`SELECT id, nombre, estado, max_boletos, total_boletos_vendidos FROM ${tS} WHERE id = $1`, [idRaw]);
    const s = sel.rows[0] as { id: string; nombre: string; estado: string; max_boletos: number; total_boletos_vendidos: number | null } | undefined;
    if (!s) {
      return NextResponse.json({ ok: false, error: "Sorteo no encontrado" }, { status: 404 });
    }
    const vend = await pool.query(
      `SELECT COALESCE(SUM(cantidad_boletos), 0)::bigint AS n FROM ${tE}
       WHERE sorteo_id = $1 AND estado_pago IN ('confirmado', 'pendiente_revision')`,
      [s.id]
    );
    const total = Number(s.max_boletos) || 0;
    const vendidos = Number(vend.rows[0]?.n ?? 0);
    // Igual que la lista, el bot y el freno de venta: los números anulados no se reutilizan.
    const totalVendidos = Number(s.total_boletos_vendidos ?? 0) || 0;
    return NextResponse.json(
      {
        ok: true,
        nombre: s.nombre,
        estado: s.estado,
        total,
        vendidos,
        disponibles: Math.max(0, total - totalVendidos),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    console.error("[sorteo-contador]", e instanceof Error ? e.message : String(e));
    return NextResponse.json({ ok: false, error: "Error al leer el sorteo" }, { status: 500 });
  }
}
