import Link from "next/link";
import { fetchVentasFeria } from "@/lib/mercaderia/ventas-feria";
import type { MercVendedor } from "@/lib/mercaderia/types";

export type FeriaSp = Record<string, string | string[] | undefined>;

function pickStr(sp: FeriaSp, key: string): string | undefined {
  const v = sp[key];
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v[0]) return v[0];
  return undefined;
}
function gs(n: number) {
  return `${(Number(n) || 0).toLocaleString("es-PY")} ₲`;
}
const isYmd = (v: string | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

const inputCls = "rounded border border-slate-300 px-2 py-1.5 text-sm";
const th = "px-4 py-2 text-[10px] uppercase tracking-[0.1em] text-slate-500";

/** Ventas marcadas como "Feria": productos, cantidades y montos (para pagar la comisión de feria a mano). */
export default async function FeriaReport({
  sp,
  vendedores,
  action,
  titulo = "Productos vendidos en feria",
}: {
  sp: FeriaSp;
  vendedores: MercVendedor[];
  action: string;
  titulo?: string;
}) {
  const desdeRaw = pickStr(sp, "desde")?.trim();
  const hastaRaw = pickStr(sp, "hasta")?.trim();
  const desde = isYmd(desdeRaw) ? desdeRaw : undefined;
  const hasta = isYmd(hastaRaw) ? hastaRaw : undefined;
  const vendedorId = pickStr(sp, "vendedor")?.trim() || undefined;

  const rep = await fetchVentasFeria({ desde, hasta, vendedorId });

  return (
    <section id="feria" className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div>
        <h4 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-600">🎪 {titulo}</h4>
        <p className="mt-1 text-xs text-slate-500">
          Ventas marcadas como “Feria”. La comisión de feria se paga manualmente (menor a la normal); la columna
          “Comisión normal” es solo de referencia.
        </p>
      </div>

      <form method="get" action={`${action}#feria`} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Feria desde
          <input type="date" name="desde" defaultValue={desde ?? ""} className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Feria hasta
          <input type="date" name="hasta" defaultValue={hasta ?? ""} className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-600">
          Vendedor (feria)
          <select name="vendedor" defaultValue={vendedorId ?? ""} className={inputCls}>
            <option value="">Todos</option>
            {vendedores.map((v) => (
              <option key={v.id} value={v.id}>
                {v.nombre}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="rounded-xl bg-[#4FAEB2] px-4 py-2 text-sm font-semibold text-white hover:bg-[#3F8E91]">
          Ver ventas de feria
        </button>
        <Link href={action} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
          Limpiar
        </Link>
      </form>

      {rep.error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{rep.error}</div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 p-3">
              <p className="text-[10px] uppercase tracking-[0.12em] text-slate-500">Ventas de feria</p>
              <p className="text-xl font-bold tabular-nums">{rep.totalVentas}</p>
            </div>
            <div className="rounded-xl border border-slate-200 p-3">
              <p className="text-[10px] uppercase tracking-[0.12em] text-slate-500">Unidades vendidas</p>
              <p className="text-xl font-bold tabular-nums">{rep.totalCantidad}</p>
            </div>
            <div className="rounded-xl border border-slate-200 p-3">
              <p className="text-[10px] uppercase tracking-[0.12em] text-slate-500">Monto vendido en feria</p>
              <p className="text-xl font-bold tabular-nums text-[#3F8E91]">{gs(rep.totalMonto)}</p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <p className="mb-1 text-xs font-semibold text-slate-700">Por vendedor (para pagar la comisión)</p>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100">
                  <th className={`${th} text-left`}>Vendedor</th>
                  <th className={`${th} text-right`}>Ventas</th>
                  <th className={`${th} text-right`}>Unidades</th>
                  <th className={`${th} text-right`}>Monto</th>
                  <th className={`${th} text-right`}>Comisión normal (ref.)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rep.porVendedor.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-5 text-center text-sm text-slate-500">
                      No hay ventas de feria en este período.
                    </td>
                  </tr>
                ) : (
                  rep.porVendedor.map((v) => (
                    <tr key={v.vendedor_id}>
                      <td className="px-4 py-2">{v.vendedor}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{v.ventas}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{v.cantidad}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{gs(v.monto)}</td>
                      <td className="px-4 py-2 text-right tabular-nums text-amber-700">{gs(v.comision_normal)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto">
            <p className="mb-1 text-xs font-semibold text-slate-700">Por producto</p>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100">
                  <th className={`${th} text-left`}>Producto</th>
                  <th className={`${th} text-right`}>Cantidad</th>
                  <th className={`${th} text-right`}>Monto</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rep.porProducto.map((p) => (
                  <tr key={p.producto}>
                    <td className="px-4 py-2">{p.producto}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{p.cantidad}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{gs(p.monto)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto">
            <p className="mb-1 text-xs font-semibold text-slate-700">Detalle de ventas</p>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100">
                  <th className={`${th} text-left`}>Fecha</th>
                  <th className={`${th} text-left`}>Vendedor</th>
                  <th className={`${th} text-left`}>Producto</th>
                  <th className={`${th} text-right`}>Cantidad</th>
                  <th className={`${th} text-right`}>Monto</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rep.items.map((i, idx) => (
                  <tr key={`${i.venta_id}-${idx}`}>
                    <td className="px-4 py-2">{i.fecha}</td>
                    <td className="px-4 py-2">{i.vendedor}</td>
                    <td className="px-4 py-2">{i.producto}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{i.cantidad}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{gs(i.monto)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-[11px] text-slate-400">
              El monto por producto reparte el monto real de cada venta según el precio de lista de sus productos.
            </p>
          </div>
        </>
      )}
    </section>
  );
}
