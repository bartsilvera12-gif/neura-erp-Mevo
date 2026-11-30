import Link from "next/link";
import { requireAdminOrRedirect } from "@/lib/mercaderia/guard-admin";
import { fetchHistorialCargas, fmtFechaHoraAsuncion } from "@/lib/mercaderia/historial-cargas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Sp = Record<string, string | string[] | undefined>;

function pickStr(sp: Sp, key: string): string | undefined {
  const v = sp[key];
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v[0]) return v[0];
  return undefined;
}

function num(n: number) {
  return (Number(n) || 0).toLocaleString("es-PY");
}

const INPUT =
  "rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-[#4FAEB2] focus:outline-none focus:ring-2 focus:ring-[#4FAEB2]/20";
const LABEL = "text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500";

export default async function HistorialCargasPage({ searchParams }: { searchParams?: Sp | Promise<Sp> }) {
  await requireAdminOrRedirect();

  const sp = await Promise.resolve(searchParams ?? {});
  const vendedorId = pickStr(sp, "vendedor_id")?.trim();
  const productoId = pickStr(sp, "producto_id")?.trim();
  const desde = pickStr(sp, "desde")?.trim() || "";
  const hasta = pickStr(sp, "hasta")?.trim() || "";
  const vSel = vendedorId && vendedorId !== "all" ? vendedorId : null;
  const pSel = productoId && productoId !== "all" ? productoId : null;

  const rep = await fetchHistorialCargas({ vendedorId: vSel, productoId: pSel, desde, hasta });

  const qs = new URLSearchParams();
  if (vSel) qs.set("vendedor_id", vSel);
  if (pSel) qs.set("producto_id", pSel);
  if (desde) qs.set("desde", desde);
  if (hasta) qs.set("hasta", hasta);
  const excelHref = `/api/mercaderia/asignaciones/export?${qs.toString()}`;

  const alcance = rep.vendedorNombre ? `Vendedor: ${rep.vendedorNombre}` : "Todos los vendedores";

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Historial de cargas</h1>
          <p className="mt-1 text-sm text-slate-500">
            Cargas (+) y retiros (−) de mercadería · {alcance}
          </p>
        </div>
        <a
          href={excelHref}
          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm font-semibold text-emerald-700 shadow-sm hover:bg-emerald-100"
        >
          📊 Exportar Excel
        </a>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-[#4FAEB2]/45 bg-white p-5 shadow-sm">
          <p className={LABEL}>Movimientos</p>
          <p className="mt-1 text-3xl font-bold tabular-nums text-slate-900">{num(rep.cantidadMovimientos)}</p>
        </div>
        <div className="rounded-2xl border border-[#4FAEB2]/45 bg-white p-5 shadow-sm">
          <p className={LABEL}>Unidades cargadas</p>
          <p className="mt-1 text-3xl font-bold tabular-nums text-emerald-700">+{num(rep.totalCargado)}</p>
        </div>
        <div className="rounded-2xl border border-[#4FAEB2]/45 bg-white p-5 shadow-sm">
          <p className={LABEL}>Unidades retiradas</p>
          <p className="mt-1 text-3xl font-bold tabular-nums text-amber-700">−{num(rep.totalRetirado)}</p>
        </div>
      </div>

      <form method="get" className="rounded-2xl border border-[#4FAEB2]/45 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Vendedor</span>
            <select name="vendedor_id" defaultValue={vSel ?? "all"} className={`${INPUT} w-[220px]`}>
              <option value="all">Todos los vendedores</option>
              {rep.vendedores.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.nombre}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Producto</span>
            <select name="producto_id" defaultValue={pSel ?? "all"} className={`${INPUT} w-[240px]`}>
              <option value="all">Todos los productos</option>
              {rep.productos.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nombre}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Desde</span>
            <input type="date" name="desde" defaultValue={desde} className={INPUT} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Hasta</span>
            <input type="date" name="hasta" defaultValue={hasta} className={INPUT} />
          </label>
          <button
            type="submit"
            className="rounded-xl bg-[#4FAEB2] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#3F8E91]"
          >
            Filtrar
          </button>
          <Link
            href="/mercaderia/historial-cargas"
            className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm hover:bg-[#4FAEB2]/5"
          >
            Limpiar
          </Link>
        </div>
      </form>

      <div className="overflow-hidden rounded-2xl border border-[#4FAEB2]/45 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px]">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/80">
                {["Fecha y hora", "Vendedor", "Producto", "Cantidad", "Costo unit.", "Notas", "Hecho por"].map((h, i) => (
                  <th
                    key={h}
                    className={`px-4 py-3 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${
                      i === 3 || i === 4 ? "text-right" : "text-left"
                    }`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rep.rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                    No hay movimientos para este filtro.
                  </td>
                </tr>
              ) : (
                rep.rows.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/80">
                    <td className="whitespace-nowrap px-4 py-3 text-sm tabular-nums text-slate-700">
                      {fmtFechaHoraAsuncion(r.created_at)}
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-800">{r.vendedor_nombre}</td>
                    <td className="px-4 py-3 text-sm font-medium text-slate-800">{r.producto_nombre}</td>
                    <td
                      className={`px-4 py-3 text-right text-sm font-semibold tabular-nums ${
                        r.cantidad >= 0 ? "text-emerald-700" : "text-amber-700"
                      }`}
                    >
                      {r.cantidad >= 0 ? "+" : "−"}
                      {num(Math.abs(r.cantidad))}
                    </td>
                    <td className="px-4 py-3 text-right text-sm tabular-nums text-slate-600">
                      {num(r.costo_unitario)} ₲
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-600">{r.notas ?? "—"}</td>
                    <td className="px-4 py-3 text-sm text-slate-600">
                      {r.cantidad >= 0 ? "cargado por " : "retirado por "}
                      {r.creado_por_nombre}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      {rep.truncado ? (
        <p className="text-xs text-amber-600">Se muestran los 5.000 movimientos más recientes. Acotá las fechas para ver el resto.</p>
      ) : null}
      <p className="text-xs text-slate-400">Fechas y horas en hora de Asunción. Visible solo para administradores.</p>
    </div>
  );
}
