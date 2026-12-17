import type { ComprobanteValidationSettings, DatosBancariosEsperadosConfig } from "@/lib/chat/comprobante-validation-types";

export type BankDetailsOcr = {
  titular: string;
  numero_cuenta: string;
  alias: string;
};

export type BankValidationAuditStatus =
  | "omitido_config"
  | "omitido_sin_esperado"
  | "omitido_sin_ocr_bancario"
  | "coincide"
  | "discrepancia";

export type BankValidationAudit = {
  bank_val_titular_esperado: string | null;
  bank_val_cuenta_esperada: string | null;
  bank_val_alias_esperado: string | null;
  bank_val_titular_ocr: string | null;
  bank_val_cuenta_ocr: string | null;
  bank_val_alias_ocr: string | null;
  bank_val_coincidencias: number | null;
  bank_val_min_requeridas: number | null;
  bank_val_status: BankValidationAuditStatus | null;
};

function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "");
}

/** Titular / alias: minúsculas, sin acentos, espacios colapsados. */
export function normalizeBankText(s: string): string {
  return stripAccents(s.trim().toLowerCase()).replace(/\s+/g, " ").trim();
}

/** Cuenta: solo dígitos. */
export function normalizeBankAccountDigits(s: string): string {
  return String(s).replace(/\D/g, "");
}

/**
 * Dígitos significativos de una cuenta: sin ceros a la izquierda.
 * Ninguna cuenta bancaria real empieza en 0; algunos comprobantes (p. ej. Basa)
 * anteponen uno o varios ceros al número destino. Ese cero es ruido, no dato.
 */
export function significantAccountDigits(s: string): string {
  return normalizeBankAccountDigits(s).replace(/^0+/, "");
}

/**
 * Núcleo de un alias tipo teléfono/CI: sin ceros a la izquierda ni prefijo país 595.
 * El alias local "0994350953" aparece en los comprobantes como "+595994350953";
 * ambos comparten el núcleo "994350953".
 */
export function significantPhoneDigits(s: string): string {
  let d = normalizeBankAccountDigits(s).replace(/^0+/, "");
  if (d.startsWith("595") && d.length > 9) d = d.slice(3);
  return d;
}

/**
 * Heurística mínima sobre texto OCR completo (no reemplaza el extractor de monto/referencia).
 */
export function extractBankDetailsFromOcr(fullText: string): BankDetailsOcr {
  const t = fullText || "";

  let alias = "";
  const aliasPatterns = [
    /(?:^|\n|\r)\s*alias\s*[:\s.-]+\s*([A-Za-z0-9._-]{3,48})/im,
    /\bALIAS\s*[:\s]+\s*([A-Za-z0-9._-]{3,48})/,
    /(?:cvu|cbu)\s*[:\s.-]+\s*([A-Za-z0-9]{8,32})/i,
  ];
  for (const re of aliasPatterns) {
    const m = t.match(re);
    if (m?.[1]) {
      alias = m[1].trim();
      break;
    }
  }

  let numero_cuenta = "";
  const cuentaRe =
    /(?:cuenta|n[°º]?\s*cuenta|c\/a|c\.?\s*a\.?|c\.?\s*c\.?|cta\.?|caja\s+de\s+ahorro|cuenta\s+corriente)\s*[:\s#.-]*([0-9][0-9\s.\-]{5,24})/i;
  const cm = t.match(cuentaRe);
  if (cm?.[1]) {
    numero_cuenta = normalizeBankAccountDigits(cm[1]);
  }
  if (!numero_cuenta || numero_cuenta.length < 6) {
    const runs = [...t.matchAll(/\b(\d{8,18})\b/g)];
    if (runs.length > 0) {
      const best = runs.sort((a, b) => b[1].length - a[1].length)[0]?.[1] ?? "";
      if (best.length >= 8) numero_cuenta = best;
    }
  }

  let titular = "";
  const titRe =
    /(?:titular|beneficiario|orden\s+de|a\s+nombre\s+de|a\s+favor\s+de|favor\s+de|destinatario)\s*[:\s#.-]+([^\n\r|]{3,100})/i;
  const tm = t.match(titRe);
  if (tm?.[1]) {
    titular = tm[1]
      .split(/[\n\r|]/)[0]
      .replace(/\s+/g, " ")
      .trim();
  }

  return { titular, numero_cuenta, alias };
}

function hasAnyOcrBank(b: BankDetailsOcr): boolean {
  return Boolean(b.titular.trim() || b.numero_cuenta.trim() || b.alias.trim());
}

function countExpectedNonEmpty(e: DatosBancariosEsperadosConfig): number {
  let n = 0;
  if (e.titular.trim()) n++;
  if (e.numero_cuenta.trim()) n++;
  if (e.alias.trim()) n++;
  return n;
}

function titularMatches(expected: string, ocr: string): boolean {
  const a = normalizeBankText(expected);
  const b = normalizeBankText(ocr);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  // Distinto orden de palabras: "Marcos Eduardo Valdez Ocampos" vs "Valdez Ocampos Marcos Eduardo".
  // Todas las palabras (>=3 letras) del nombre esperado están presentes en el OCR.
  const bWords = new Set(b.split(" ").filter((w) => w.length >= 3));
  const aWords = a.split(" ").filter((w) => w.length >= 3);
  if (aWords.length >= 2 && aWords.every((w) => bWords.has(w))) return true;
  return false;
}

function cuentaMatches(expected: string, ocr: string): boolean {
  // Comparamos por dígitos significativos (sin ceros a la izquierda que agrega el banco)
  // y aceptamos que una sea prefijo o sufijo de la otra: los comprobantes a veces
  // muestran la cuenta destino truncada al inicio o al final ("AH-052500597130…").
  const a = significantAccountDigits(expected);
  const b = significantAccountDigits(ocr);
  if (a.length < 4 || b.length < 4) return false;
  if (a === b) return true;
  // Prefijo/sufijo: exigir solape sustancial (>=6 dígitos) para no matchear
  // cuentas cortas ajenas que casualmente empiecen/terminen igual.
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 6 && (longer.startsWith(shorter) || longer.endsWith(shorter))) return true;
  return false;
}

function aliasMatches(expected: string, ocr: string): boolean {
  const a = normalizeBankText(expected);
  const b = normalizeBankText(ocr);
  if (!a || !b) return false;
  if (a === b) return true;
  const da = significantPhoneDigits(expected);
  const db = significantPhoneDigits(ocr);
  // Si ambos tienen núcleo numérico (teléfono/CI/RUC), decidir SOLO por él, tolerando
  // +595 y ceros ("0994350953" ↔ "+595994350953"). No usar substring de texto acá: evita
  // que una cola corta ("350953") matchee por estar contenida en el número esperado.
  if (da.length >= 6 && db.length >= 6) {
    if (da === db) return true;
    const shorter = da.length <= db.length ? da : db;
    const longer = da.length <= db.length ? db : da;
    return shorter.length >= 8 && (longer.startsWith(shorter) || longer.endsWith(shorter));
  }
  // Alias de texto (no numérico): includes con longitud mínima.
  return a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a));
}

/**
 * True si la referencia extraída por OCR coincide con identificadores bancarios configurados
 * (cuenta, alias, RUC/dígitos en titular). Esa cadena no debe usarse como clave de duplicado
 * fuerte: suele ser cuenta destino o dato estático repetido, no número de operación.
 */
export function ocrReferenciaMatchesConfiguredMerchantIdentifiers(
  refRaw: string | null | undefined,
  datos: DatosBancariosEsperadosConfig | undefined | null
): boolean {
  if (!datos || !(refRaw ?? "").trim()) return false;
  const ref = (refRaw ?? "").trim();

  if (datos.numero_cuenta.trim() && cuentaMatches(datos.numero_cuenta, ref)) return true;
  if (datos.alias.trim() && aliasMatches(datos.alias, ref)) return true;

  const titDig = normalizeBankAccountDigits(datos.titular);
  const refDig = normalizeBankAccountDigits(ref);
  if (titDig.length >= 6 && refDig.length >= 6 && titDig === refDig) return true;

  return false;
}

/**
 * Si los regex no encontraron campos, o devolvieron algo que no coincide, pero el texto OCR
 * contiene los valores del canal, usamos esos (comprobantes sin etiquetas o extractor enganchando otro bloque).
 */
function supplementBankDetailsFromFullText(
  fullText: string,
  expected: DatosBancariosEsperadosConfig,
  ocr: BankDetailsOcr
): BankDetailsOcr {
  const ft = fullText || "";
  const mergedNorm = normalizeBankText(ft);
  const digitsBlob = normalizeBankAccountDigits(ft);

  const out: BankDetailsOcr = {
    titular: ocr.titular.trim(),
    numero_cuenta: ocr.numero_cuenta.trim(),
    alias: ocr.alias.trim(),
  };

  const titExp = expected.titular.trim();
  if (titExp) {
    const nt = normalizeBankText(titExp);
    /**
     * Contigua ("marcos valdez" aparece tal cual) sigue valiendo como antes.
     * Pero muchos bancos escriben "Enviada a APELLIDO NOMBRES" (UENO), o incluyen
     * segundo nombre / segundo apellido entre medio, y ahí el `includes` estricto
     * fallaba. Se acepta también cuando todas las palabras del nombre esperado
     * (>=3 letras) están presentes en el texto, en cualquier orden. Es el mismo
     * criterio que `titularMatches` aplica al comparar, así que no relaja nada
     * que no habría aceptado igual una vez extraído.
     */
    const inTextContiguous = nt.length >= 3 && mergedNorm.includes(nt);
    let inTextByWords = false;
    if (!inTextContiguous) {
      const expectedWords = nt.split(" ").filter((w) => w.length >= 3);
      if (expectedWords.length >= 2) {
        const textWords = new Set(mergedNorm.split(" ").filter((w) => w.length >= 3));
        inTextByWords = expectedWords.every((w) => textWords.has(w));
      }
    }
    if ((inTextContiguous || inTextByWords) && (!out.titular || !titularMatches(titExp, out.titular))) {
      out.titular = titExp;
    }
  }

  const cuentaExp = expected.numero_cuenta.trim();
  const cuentaDig = normalizeBankAccountDigits(cuentaExp);
  if (cuentaDig.length >= 6) {
    if (digitsBlob.includes(cuentaDig) && (!out.numero_cuenta || !cuentaMatches(cuentaExp, out.numero_cuenta))) {
      out.numero_cuenta = cuentaDig;
    }
  }

  const aliasExp = expected.alias.trim();
  if (aliasExp) {
    const na = normalizeBankText(aliasExp);
    const aliasDig = normalizeBankAccountDigits(aliasExp);
    const inTextNorm = na.length >= 2 && mergedNorm.includes(na);
    const inTextDig = aliasDig.length >= 6 && digitsBlob.includes(aliasDig);
    if (
      (inTextNorm || inTextDig) &&
      (!out.alias || !aliasMatches(aliasExp, out.alias))
    ) {
      out.alias = aliasExp;
    }
  }

  return out;
}

function countPairwiseMatches(expected: DatosBancariosEsperadosConfig, ocr: BankDetailsOcr): number {
  // Cross-field: cada dato esperado se busca en CUALQUIER campo leído por el OCR, no solo
  // en el campo homónimo. El extractor a veces asigna el valor al slot equivocado —el
  // alias-teléfono suele caer en "cuenta", "mobile" cae en "alias"— y un pago legítimo
  // terminaba rechazado. Si tu cuenta/alias/nombre aparece en el comprobante, el dinero fue
  // a vos, sin importar la etiqueta del campo.
  const fields = [ocr.titular, ocr.numero_cuenta, ocr.alias].map((f) => (f ?? "").trim()).filter(Boolean);
  let m = 0;
  if (expected.titular.trim() && fields.some((f) => titularMatches(expected.titular, f))) m++;
  if (expected.numero_cuenta.trim() && fields.some((f) => cuentaMatches(expected.numero_cuenta, f))) m++;
  if (expected.alias.trim() && fields.some((f) => aliasMatches(expected.alias, f))) m++;
  return m;
}

/** ¿La cuenta o el alias esperados aparecen en algún campo leído del comprobante? */
function cuentaOAliasCoincide(expected: DatosBancariosEsperadosConfig, ocr: BankDetailsOcr): boolean {
  const fields = [ocr.titular, ocr.numero_cuenta, ocr.alias].map((f) => (f ?? "").trim()).filter(Boolean);
  if (expected.numero_cuenta.trim() && fields.some((f) => cuentaMatches(expected.numero_cuenta, f))) return true;
  if (expected.alias.trim() && fields.some((f) => aliasMatches(expected.alias, f))) return true;
  return false;
}

export type ValidateReceiptBankDataResult =
  | { apply: false; audit: BankValidationAudit }
  | { apply: true; ok: true; audit: BankValidationAudit }
  | { apply: true; ok: false; audit: BankValidationAudit; motivoDetalle: string };

const emptyAuditPartial = (): Omit<BankValidationAudit, "bank_val_status"> => ({
  bank_val_titular_esperado: null,
  bank_val_cuenta_esperada: null,
  bank_val_alias_esperado: null,
  bank_val_titular_ocr: null,
  bank_val_cuenta_ocr: null,
  bank_val_alias_ocr: null,
  bank_val_coincidencias: null,
  bank_val_min_requeridas: null,
});

/**
 * Compara datos bancarios del OCR con los configurados en el canal (no usa flujo).
 */
export function validateReceiptBankDataAgainstExpected(
  settings: ComprobanteValidationSettings,
  fullTextOcr: string
): ValidateReceiptBankDataResult {
  const baseAudit = (status: BankValidationAuditStatus): BankValidationAudit => ({
    ...emptyAuditPartial(),
    bank_val_status: status,
  });

  if (!settings.validar_datos_bancarios_ocr) {
    return { apply: false, audit: baseAudit("omitido_config") };
  }

  const exp = settings.datos_bancarios_esperados;
  const nExp = countExpectedNonEmpty(exp);
  if (nExp === 0) {
    return { apply: false, audit: baseAudit("omitido_sin_esperado") };
  }

  const ocrRaw = extractBankDetailsFromOcr(fullTextOcr);
  const ocr = supplementBankDetailsFromFullText(fullTextOcr, exp, ocrRaw);
  if (!hasAnyOcrBank(ocr)) {
    return {
      apply: false,
      audit: {
        bank_val_titular_esperado: exp.titular.trim() || null,
        bank_val_cuenta_esperada: exp.numero_cuenta.trim() || null,
        bank_val_alias_esperado: exp.alias.trim() || null,
        bank_val_titular_ocr: null,
        bank_val_cuenta_ocr: null,
        bank_val_alias_ocr: null,
        bank_val_coincidencias: null,
        bank_val_min_requeridas: null,
        bank_val_status: "omitido_sin_ocr_bancario",
      },
    };
  }

  const minCfg = Math.max(1, Math.min(3, Math.trunc(settings.min_coincidencias_bancarias) || 1));
  const minReq = Math.min(minCfg, nExp);
  let matches = countPairwiseMatches(exp, ocr);
  // El nombre solo no alcanza si hay cuenta o alias configurados: un pago a una cuenta vieja
  // del mismo titular (o a un homónimo) pasaba con 1 coincidencia por el nombre.
  if (matches > 0 && (exp.numero_cuenta.trim() || exp.alias.trim()) && !cuentaOAliasCoincide(exp, ocr)) {
    matches = 0;
  }

  const auditFull: BankValidationAudit = {
    bank_val_titular_esperado: exp.titular.trim() || null,
    bank_val_cuenta_esperada: exp.numero_cuenta.trim() || null,
    bank_val_alias_esperado: exp.alias.trim() || null,
    bank_val_titular_ocr: ocr.titular.trim() || null,
    bank_val_cuenta_ocr: ocr.numero_cuenta.trim() || null,
    bank_val_alias_ocr: ocr.alias.trim() || null,
    bank_val_coincidencias: matches,
    bank_val_min_requeridas: minReq,
    bank_val_status: matches >= minReq ? "coincide" : "discrepancia",
  };

  const clip = (x: string, n: number) => {
    const t = x.replace(/\s+/g, " ").trim();
    return t.length <= n ? t : `${t.slice(0, n)}…`;
  };
  const titOk =
    exp.titular.trim() && ocr.titular.trim() && titularMatches(exp.titular, ocr.titular) ? "ok" : "no";
  const ctaOk =
    exp.numero_cuenta.trim() &&
    ocr.numero_cuenta.trim() &&
    cuentaMatches(exp.numero_cuenta, ocr.numero_cuenta)
      ? "ok"
      : "no";
  const aliasOk =
    exp.alias.trim() && ocr.alias.trim() && aliasMatches(exp.alias, ocr.alias) ? "ok" : "no";
  const motivoDetalle = `datos_bancarios:matches=${matches}/${minReq};titular=${titOk}:${clip(exp.titular, 24)}|${clip(ocr.titular, 24)};cuenta=${ctaOk}:${clip(exp.numero_cuenta, 16)}|${clip(ocr.numero_cuenta, 16)};alias=${aliasOk}:${clip(exp.alias, 20)}|${clip(ocr.alias, 20)}`;

  if (matches >= minReq) {
    return { apply: true, ok: true, audit: auditFull };
  }

  return { apply: true, ok: false, audit: auditFull, motivoDetalle };
}
