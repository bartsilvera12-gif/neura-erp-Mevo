"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";

type Data = { nombre: string; total: number; vendidos: number; disponibles: number };

const REFRESH_MS = 5000;

/** Pantalla pública y grande para mostrar en el Live: números disponibles del sorteo. */
export default function ContadorSorteoPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id ?? "activo";
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/public/sorteo-contador?id=${encodeURIComponent(id)}`, { cache: "no-store" });
        const j = await res.json();
        if (cancelled) return;
        if (j?.ok) {
          setData(j as Data);
          setError(false);
        } else {
          setError(true);
        }
      } catch {
        if (!cancelled) setError(true);
      }
    }
    void load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [id]);

  const pct = data && data.total > 0 ? Math.min(100, (data.disponibles / data.total) * 100) : 0;

  return (
    <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-slate-950 px-6 text-center text-white">
      <p className="mb-6 text-3xl font-semibold text-slate-300 md:text-5xl">
        {data?.nombre ?? "Sorteo"}
      </p>
      <p className="mb-2 text-2xl font-medium uppercase tracking-widest text-emerald-300 md:text-4xl">
        Números disponibles
      </p>
      <p className="text-[22vw] font-extrabold leading-none tabular-nums text-white">
        {data ? data.disponibles.toLocaleString("es-PY") : "…"}
      </p>
      {data ? (
        <>
          <div className="mt-10 h-5 w-full max-w-4xl overflow-hidden rounded-full bg-slate-800">
            <div className="h-full rounded-full bg-emerald-400 transition-all duration-700" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-4 text-xl text-slate-400 md:text-3xl">
            de {data.total.toLocaleString("es-PY")} habilitados
          </p>
        </>
      ) : null}
      {error ? <p className="mt-6 text-lg text-amber-300">Reconectando…</p> : null}
    </div>
  );
}
