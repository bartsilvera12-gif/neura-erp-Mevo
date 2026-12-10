/**
 * Interpreta la cantidad de boletas que el comprador escribe libremente en WhatsApp
 * ("10", "diez", "quiero 3 boletas"...). Devuelve null si no hay un entero >= 1 claro.
 */

const PALABRAS: Record<string, number> = {
  un: 1,
  una: 1,
  uno: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  veinte: 20,
  treinta: 30,
  cuarenta: 40,
  cincuenta: 50,
  cien: 100,
};

/** Nombres de campo (save_as_field) que el flujo usa para la cantidad de boletas. */
export const SORTEO_CANTIDAD_SAVE_FIELDS = new Set([
  "cantidad",
  "cantidad_boletos",
  "cantidad_boletas",
  "cantidad_numeros",
  "cantidad_entradas",
]);

export function isSorteoCantidadSaveField(field: string | null | undefined): boolean {
  return SORTEO_CANTIDAD_SAVE_FIELDS.has((field ?? "").trim().toLowerCase());
}

export function parseCantidadBoletasFromText(raw: string): number | null {
  const t = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
  if (!t) return null;
  const nums = t.match(/\d+/g);
  if (nums) {
    // Más de un número distinto ("2 o 3") es ambiguo.
    const distinct = new Set(nums.map((n) => Number(n)));
    if (distinct.size !== 1) return null;
    const n = [...distinct][0];
    return Number.isSafeInteger(n) && n >= 1 ? n : null;
  }
  const words = t.split(/[^a-z]+/).filter((w) => w in PALABRAS);
  const distinct = new Set(words.map((w) => PALABRAS[w]));
  if (distinct.size !== 1) return null;
  return [...distinct][0];
}
