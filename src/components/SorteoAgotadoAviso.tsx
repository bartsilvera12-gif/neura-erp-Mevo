"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { X, Lock, ArrowRight } from "lucide-react";
import { fetchWithSupabaseSession } from "@/lib/api/fetch-with-supabase-session";
import type { SorteoAgotadoAviso as Aviso } from "@/app/api/sorteos/aviso-agotado/route";

/**
 * Aviso "¡Lo lograste!" cuando un sorteo vende todo su cupo. Lo ve solo el administrador (la API
 * devuelve vacío para el resto), en cualquier pantalla, una sola vez por sorteo en este navegador
 * (se recuerda en localStorage). Se consulta al entrar y cada 2 minutos, así aparece en vivo.
 */
const CLAVE = (id: string) => `mevo_aviso_sorteo_agotado_${id}`;
const CADA_MS = 2 * 60 * 1000;

const PYG = new Intl.NumberFormat("es-PY");

function recaudadoCorto(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `₲ ${PYG.format(Math.round(m * 10) / 10)} M`;
  }
  return `₲ ${PYG.format(Math.round(n))}`;
}

function yaVisto(id: string): boolean {
  try {
    return window.localStorage.getItem(CLAVE(id)) === "1";
  } catch {
    return false;
  }
}

function marcarVisto(id: string) {
  try {
    window.localStorage.setItem(CLAVE(id), "1");
  } catch {
    /* sin storage: se vuelve a mostrar en la próxima carga */
  }
}

const CONFETI = [
  { left: "5%", color: "#FDE68A", delay: "0s" },
  { left: "15%", color: "#FCA5A5", delay: ".7s" },
  { left: "26%", color: "#A7F3D0", delay: "1.4s" },
  { left: "38%", color: "#F9A8D4", delay: ".3s" },
  { left: "51%", color: "#FDE68A", delay: "1.9s" },
  { left: "62%", color: "#93C5FD", delay: "1s" },
  { left: "73%", color: "#FCA5A5", delay: ".5s" },
  { left: "84%", color: "#A7F3D0", delay: "1.6s" },
  { left: "94%", color: "#F9A8D4", delay: "2.2s" },
];

export default function SorteoAgotadoAviso() {
  const router = useRouter();
  const [aviso, setAviso] = useState<Aviso | null>(null);

  const consultar = useCallback(async () => {
    try {
      const res = await fetchWithSupabaseSession("/api/sorteos/aviso-agotado", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json().catch(() => null)) as { success?: boolean; data?: Aviso[] } | null;
      const lista = json?.success && Array.isArray(json.data) ? json.data : [];
      const pendiente = lista.find((a) => !yaVisto(a.id)) ?? null;
      setAviso((actual) => actual ?? pendiente);
    } catch {
      /* silencioso: es solo un aviso */
    }
  }, []);

  useEffect(() => {
    void consultar();
    const t = window.setInterval(() => void consultar(), CADA_MS);
    return () => window.clearInterval(t);
  }, [consultar]);

  useEffect(() => {
    if (!aviso) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cerrar();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aviso]);

  if (!aviso) return null;

  function cerrar() {
    if (aviso) marcarVisto(aviso.id);
    setAviso(null);
  }

  function aSortear() {
    if (!aviso) return;
    marcarVisto(aviso.id);
    const id = aviso.id;
    setAviso(null);
    router.push(`/sorteos/ganador?sorteo_id=${encodeURIComponent(id)}`);
  }

  const nombre = aviso.nombre.replace(/^MEVO\s*[—-]\s*/i, "").trim() || aviso.nombre;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="aviso-agotado-titulo"
      onClick={cerrar}
    >
      <style>{`
        @keyframes mevoConfeti { 0% { transform: translateY(-20px) rotate(0) } 100% { transform: translateY(240px) rotate(540deg) } }
        @keyframes mevoSello { 0%,100% { transform: scale(1) rotate(-8deg) } 50% { transform: scale(1.08) rotate(-8deg) } }
        @keyframes mevoEntrada { 0% { opacity: 0; transform: translateY(16px) scale(.96) } 100% { opacity: 1; transform: none } }
        .mevo-confeti { position: absolute; top: -12px; width: 9px; height: 14px; border-radius: 2px; animation: mevoConfeti 2.6s linear infinite }
        .mevo-sello { animation: mevoSello 1.6s ease-in-out infinite }
        .mevo-entrada { animation: mevoEntrada .35s ease-out both }
        @media (prefers-reduced-motion: reduce) { .mevo-confeti, .mevo-sello, .mevo-entrada { animation: none } }
      `}</style>

      <div
        className="mevo-entrada relative w-full max-w-[440px] overflow-hidden rounded-[22px] bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="relative overflow-hidden bg-[#3F8E91] px-6 pb-14 pt-7 text-center">
          {CONFETI.map((c, i) => (
            <span
              key={i}
              aria-hidden
              className="mevo-confeti"
              style={{ left: c.left, background: c.color, animationDelay: c.delay }}
            />
          ))}
          <button
            type="button"
            onClick={cerrar}
            aria-label="Cerrar"
            className="absolute right-3 top-3 rounded-lg p-1.5 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
          <p className="text-[12px] font-semibold tracking-[0.2em] text-white/75">MEVO SORTEOS</p>
          <p id="aviso-agotado-titulo" className="mt-1.5 text-[30px] font-bold leading-tight text-white">
            ¡Lo lograste!
          </p>
          <p className="mt-1 text-[15px] text-white/90">Se vendieron todas las boletas</p>
        </div>

        <div className="relative -mt-6 flex justify-center">
          <div className="mevo-sello rounded-xl border-[3px] border-red-600 bg-white px-5 py-1.5 text-[18px] font-extrabold tracking-[0.15em] text-red-600 shadow-sm">
            AGOTADO
          </div>
        </div>

        <div className="px-6 pb-6 pt-4 text-center">
          <p className="text-[52px] font-extrabold leading-none text-[#3F8E91]">{PYG.format(aviso.vendidas)}</p>
          <p className="mt-1.5 text-[14px] text-slate-500">
            boletas vendidas de {PYG.format(aviso.max)}
          </p>
          <p className="mt-3 text-[15px] font-semibold text-slate-800">{nombre}</p>

          <div className="mt-4 grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-[#4FAEB2]/12 px-2 py-2.5">
              <p className="text-[11px] font-medium text-[#3F8E91]">Recaudado</p>
              <p className="mt-0.5 text-[15px] font-bold text-slate-800">{recaudadoCorto(aviso.recaudado)}</p>
            </div>
            <div className="rounded-xl bg-amber-100 px-2 py-2.5">
              <p className="text-[11px] font-medium text-amber-700">Órdenes</p>
              <p className="mt-0.5 text-[15px] font-bold text-amber-900">{PYG.format(aviso.ordenes)}</p>
            </div>
            <div className="rounded-xl bg-pink-100 px-2 py-2.5">
              <p className="text-[11px] font-medium text-pink-700">Ganadores</p>
              <p className="mt-0.5 text-[15px] font-bold text-pink-900">Por sortear</p>
            </div>
          </div>

          <p className="mt-4 flex items-center justify-center gap-1.5 text-[13px] text-slate-500">
            <Lock className="h-4 w-4 shrink-0" aria-hidden />
            Las ventas se cerraron solas y el bot ya avisa que está agotado.
          </p>

          <button
            type="button"
            onClick={aSortear}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-[#3F8E91] py-3 text-[15px] font-semibold text-white shadow-sm shadow-[#4FAEB2]/30 transition-colors hover:bg-[#357a7d]"
          >
            ¡A sortear!
            <ArrowRight className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={cerrar}
            className="mt-2 w-full py-1.5 text-[13px] text-slate-500 transition-colors hover:text-slate-700"
          >
            Lo veo después
          </button>
        </div>
      </div>
    </div>
  );
}
