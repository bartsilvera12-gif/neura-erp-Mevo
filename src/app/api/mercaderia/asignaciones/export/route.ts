import { NextRequest, NextResponse } from "next/server";
import { getAuthWithRol, isAdmin } from "@/lib/middleware/auth";
import { fetchHistorialCargas, fmtFechaHoraAsuncion } from "@/lib/mercaderia/historial-cargas";
import { buildXlsxBuffer, xlsxResponseHeaders, nowStamp } from "@/lib/excel/export";

export const runtime = "nodejs";

/**
 * GET /api/mercaderia/asignaciones/export?vendedor_id=&producto_id=&desde=&hasta=
 * Excel del historial de cargas y retiros. Solo administradores.
 */
export async function GET(request: NextRequest) {
  const auth = await getAuthWithRol(request);
  if (!auth) return new Response("Unauthorized", { status: 401 });
  if (!isAdmin(auth)) return new Response("Solo administradores", { status: 403 });

  const sp = new URL(request.url).searchParams;
  const rep = await fetchHistorialCargas({
    vendedorId: sp.get("vendedor_id"),
    productoId: sp.get("producto_id"),
    desde: sp.get("desde"),
    hasta: sp.get("hasta"),
  });
  const fileBase = `historial-cargas-${
    rep.vendedorNombre ? rep.vendedorNombre.replace(/\s+/g, "_") : "todos"
  }-${nowStamp()}`;

  const buf = buildXlsxBuffer(
    rep.rows,
    [
      { header: "FECHA_HORA", value: (r) => fmtFechaHoraAsuncion(r.created_at), width: 18 },
      { header: "VENDEDOR", value: (r) => r.vendedor_nombre, width: 22 },
      { header: "PRODUCTO", value: (r) => r.producto_nombre, width: 30 },
      { header: "TIPO", value: (r) => (r.cantidad >= 0 ? "Carga" : "Retiro"), width: 10 },
      { header: "CANTIDAD", value: (r) => r.cantidad, width: 10 },
      { header: "COSTO_UNITARIO", value: (r) => r.costo_unitario, width: 16 },
      { header: "NOTAS", value: (r) => r.notas ?? "", width: 34 },
      { header: "CREADO_POR", value: (r) => r.creado_por_nombre, width: 20 },
    ],
    { sheetName: "Historial de cargas" }
  );
  return new NextResponse(new Uint8Array(buf), { status: 200, headers: xlsxResponseHeaders(fileBase) });
}
