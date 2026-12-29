// Validador estrito de GTIN/EAN (GS1 + filtro de códigos internos ERP)
// e expansor de siglas ERP de pet shop para busca humana e seleção de SKU unitário.

import { selectBestFrontImage, isPlaceholderUrl } from '../core/image-fetcher.js';

/**
 * Valida estritamente um código GTIN/EAN (8, 12, 13 ou 14 dígitos):
 * - Rejeita placeholders ("—", "-", vazios), códigos curtos (< 8 dígitos como 10830/11237)
 * - Rejeita códigos internos de ERP/balança (prefixos 300000..., 200000..., 00000..., dígitos repetidos)
 * - Valida o dígito verificador oficial GS1 (módulo 10)
 */
export function isValidEan(gtin) {
  const s = String(gtin ?? '').trim();
  if (!/^(?:\d{8}|\d{12,14})$/.test(s)) return false;
  if (/^(\d)\1+$/.test(s)) return false;
  if (/^0{5,}/.test(s)) return false;
  if (/^0?(?:200000|300000)/.test(s)) return false;

  let sum = 0;
  for (let i = s.length - 1; i >= 0; i--) {
    sum += (s.charCodeAt(i) - 48) * ((s.length - i) % 2 ? 1 : 3);
  }
  return sum % 10 === 0;
}

function stripAccents(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function parseDecimal(numStr) {
  const n = parseFloat(String(numStr || '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function measureKind(unit) {
  const u = String(unit || '').toLowerCase();
  return u === 'ml' || u === 'l' || u === 'lt' ? 'volume' : 'mass';
}

function toBaseAmount(val, unit) {
  const u = String(unit || '').toLowerCase();
  if (u === 'kg' || u === 'kilo' || u === 'kilos' || u === 'l' || u === 'lt') {
    return Math.round(val * 1000);
  }
  return Math.round(val);
}

export function formatUnitMeasure(baseAmount, kind = 'mass') {
  if (!baseAmount || baseAmount <= 0) return '';
  if (kind === 'volume') {
    if (baseAmount >= 1000) {
      const liters = Number((baseAmount / 1000).toFixed(3));
      return `${String(liters).replace('.', ',')}l`;
    }
    return `${baseAmount}ml`;
  }
  if (baseAmount >= 1000) {
    const kg = Number((baseAmount / 1000).toFixed(3));
    return `${String(kg).replace('.', ',')}kg`;
  }
  return `${baseAmount}g`;
}

const MULTIPACK_RE =
  /(^|[^a-z0-9])(?:(?:sc|fd|cx|pct|disp|dsp|fardo|caixa|display)\s*)?(?:\d{1,3}\s*[x×]\s*)+(\d+(?:[.,]\d+)?)\s*(kg|kilos?|gr|g|ml|lt|l)?\b/i;

const HAS_EXPLICIT_MEASURE_RE = /\b\d+(?:[.,]\d+)?\s*(?:kg|kilos?|gr|g|ml|lt|l)\b/i;

/**
 * Remove contagens logísticas de caixa/fardo/display que não representam peso/volume unitário
 * (ex.: "20X1", "12X1", "1X20", "CX20X1", "20X1UN", "C/20", "DISP 12UN"),
 * preservando multipacks com peso/volume real ("10x1KG", "FD4X2,5KG", "12X60G", "10,1KG (10x1,01)")
 * e dimensões ("60X60CM").
 */
export function stripWholesalePackCounts(text) {
  let s = String(text ?? '');
  if (!s) return '';

  // 1. N×1 ou 1×N sem unidade de peso/volume/dimensão (ex.: 20X1, 12X1, 1X20, CX20X1, 20X1UN)
  s = s.replace(
    /\b(?:CX|FD|DISP|DSP|PCT|DP|EMB)?\s*\d{1,3}\s*[x×]\s*1(?:\s*(?:UN|UND|UNID|UNIDADES?|PC|PCS))?\b(?![.,]\d|\s*(?:kg|kilos?|gr|g|ml|lt|l|cm|mm|m)\b)/gi,
    ' '
  );
  s = s.replace(
    /\b(?:CX|FD|DISP|DSP|PCT|DP|EMB)?\s*1\s*[x×]\s*\d{1,3}(?:\s*(?:UN|UND|UNID|UNIDADES?|PC|PCS))?\b(?![.,]\d|\s*(?:kg|kilos?|gr|g|ml|lt|l|cm|mm|m)\b)/gi,
    ' '
  );

  // 2. Contagens logísticas explícitas (ex.: C/20, C/12UN, CX 12, FD 10UN, DISP 20)
  s = s.replace(
    /\b(?:CX|FD|DISP|DSP|PCT|DP|EMB)\s*(?:C\/\s*|COM\s*)?\d{1,3}(?:\s*(?:UN|UND|UNID|UNIDADES?|PC|PCS|SACHES?|LATAS?))?\b(?![.,]\d|\s*[x×]|\s*(?:kg|kilos?|gr|g|ml|lt|l|cm|mm|m)\b)/gi,
    ' '
  );
  s = s.replace(
    /\bC\/\s*\d{1,3}(?:\s*(?:UN|UND|UNID|UNIDADES?|PC|PCS))?\b(?![.,]\d|\s*(?:kg|kilos?|gr|g|ml|lt|l|cm|mm|m)\b)/gi,
    ' '
  );

  // 3. Se já existe peso/volume explícito na descrição (ex.: 55G, 80ML), remove multiplicadores inteiros avulsos fora de parênteses (ex.: 12X2, 6X4)
  if (HAS_EXPLICIT_MEASURE_RE.test(s)) {
    s = s.replace(
      /(^|[\s\-–—|/])(?:CX|FD|DISP|DSP|PCT|DP|EMB)?\s*\d{1,3}\s*[x×]\s*\d{1,3}(?:\s*(?:UN|UND|UNID|UNIDADES?|PC|PCS))?\b(?![.,]\d|\s*(?:kg|kilos?|gr|g|ml|lt|l|cm|mm|m)\b)(?!\s*\))/gi,
      '$1'
    );
  }

  s = s.replace(/\(\s*\)/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

const PROMO_WEIGHT_RE =
  /(^|[^a-z0-9])(?:(?:sc|fd|cx|pct|disp|dsp|saco)\s*)?(\d+(?:[.,]\d+)?)\s*(kg|kilos?|gr|g|ml|lt|l)?\s*\+\s*(\d+(?:[.,]\d+)?)\s*(kg|kilos?|gr|g|ml|lt|l)\b(?:\s*(?:gratis|promo))?/i;

const SIMPLE_WEIGHT_RE =
  /(^|[^a-z0-9])(?:(?:sc|fd|cx|pct|disp|dsp|saco)\s*)?(\d+(?:[.,]\d+)?)\s*(kg|kilos?|gr|g|ml|lt|l)\b/i;

/**
 * Extrai o peso/volume unitário e os termos de peso aceitos para busca e seleção de SKU.
 * - FD4X2,5KG -> unitWeight: "2,5kg", acceptedWeights: ["2,5kg"]
 * - CX18X100G -> unitWeight: "100g", acceptedWeights: ["100g"]
 * - 12X60G -> unitWeight: "60g", acceptedWeights: ["60g"]
 * - 15KG+1,5KG -> unitWeight: "15kg", acceptedWeights: ["15kg", "16,5kg"]
 */
export function extractUnitWeights(erpDesc, explicitUnitWeight = '') {
  const s = stripAccents(stripWholesalePackCounts(erpDesc)).toLowerCase();

  const mMulti = s.match(MULTIPACK_RE);
  if (mMulti) {
    const val = parseDecimal(mMulti[2]);
    const rawUnit = mMulti[3] || (val > 0 && val <= 30 ? 'kg' : 'g');
    const kind = measureKind(rawUnit);
    const base = toBaseAmount(val, rawUnit);
    const label = formatUnitMeasure(base, kind);
    if (base > 0) {
      return {
        hasMeasure: true,
        isMultipack: true,
        isPromo: false,
        kind,
        unitWeight: label,
        acceptedWeights: [label],
        acceptedAmounts: [base],
      };
    }
  }

  const mPromo = s.match(PROMO_WEIGHT_RE);
  if (mPromo) {
    const u2 = mPromo[5];
    const u1 = mPromo[3] || u2;
    const kind = measureKind(u2);
    const base1 = toBaseAmount(parseDecimal(mPromo[2]), u1);
    const base2 = toBaseAmount(parseDecimal(mPromo[4]), u2);
    const total = base1 + base2;
    if (base1 > 0 && base2 > 0) {
      const label1 = formatUnitMeasure(base1, kind);
      const labelTotal = formatUnitMeasure(total, kind);
      const acceptedWeights = label1 === labelTotal ? [label1] : [label1, labelTotal];
      const acceptedAmounts = base1 === total ? [base1] : [base1, total];
      return {
        hasMeasure: true,
        isMultipack: false,
        isPromo: true,
        kind,
        unitWeight: label1,
        acceptedWeights,
        acceptedAmounts,
      };
    }
  }

  const mSimple = s.match(SIMPLE_WEIGHT_RE);
  if (mSimple) {
    const val = parseDecimal(mSimple[2]);
    const kind = measureKind(mSimple[3]);
    const base = toBaseAmount(val, mSimple[3]);
    const label = formatUnitMeasure(base, kind);
    if (base > 0) {
      return {
        hasMeasure: true,
        isMultipack: false,
        isPromo: false,
        kind,
        unitWeight: label,
        acceptedWeights: [label],
        acceptedAmounts: [base],
      };
    }
  }

  // Peso abreviado sem unidade no fim da descrição ERP (ex.: "QUATREE SUPREME GATO CASTRADO FRANGO 15")
  const mTrailingKg = s.match(/\b(10|10[.,]1|12|15|20|25)\s*$/);
  if (mTrailingKg) {
    const base = toBaseAmount(parseDecimal(mTrailingKg[1]), 'kg');
    const label = formatUnitMeasure(base, 'mass');
    return {
      hasMeasure: true,
      isMultipack: false,
      isPromo: false,
      kind: 'mass',
      unitWeight: label,
      acceptedWeights: [label],
      acceptedAmounts: [base],
    };
  }

  if (explicitUnitWeight && String(explicitUnitWeight).trim() && explicitUnitWeight !== erpDesc) {
    return extractUnitWeights(String(explicitUnitWeight), '');
  }

  return {
    hasMeasure: false,
    isMultipack: false,
    isPromo: false,
    kind: null,
    unitWeight: '',
    acceptedWeights: [],
    acceptedAmounts: [],
  };
}

const WHOLESALE_PACK_TOKENS = new Set([
  'SC', 'FD', 'CX', 'PCT', 'DISP', 'DSP', 'PROMO',
  'FARDO', 'FARDOS', 'CAIXA', 'CAIXAS', 'DISPLAY', 'SACO',
]);

const SINGLE_TOKEN_EXPANSIONS = Object.freeze({
  // Marcas / linhas
  GN: 'Guabi Natural',
  GP: 'GranPlus',
  GRANPLUS: 'GranPlus',
  GMT: 'Gourmet',
  PREM: 'Premier',
  // Tipo / porte / fase
  BIF: 'Bifinho',
  SH: 'Sache',
  SACH: 'Sache',
  SCH: 'Sache',
  SACHE: 'Sache',
  MP: 'Mini e Pequeno',
  MNPQ: 'Mini e Pequeno',
  MG: 'Medio e Grande',
  MDGD: 'Medio e Grande',
  RP: 'Racas Pequenas',
  RMG: 'Racas Medias e Grandes',
  GDE: 'Grandes e Gigantes',
  GIG: 'Grandes e Gigantes',
  AD: 'Adultos',
  FILH: 'Filhotes',
  FHT: 'Filhotes',
  CAST: 'Castrados',
  CASTR: 'Castrados',
  CST: 'Castrados',
  TD: 'Todas as Racas',
  TDTM: 'Todas as Racas',
  SP: 'Super Premium',
  // Sabores / atributos
  FRA: 'Frango',
  FRG: 'Frango',
  FGO: 'Frango',
  AR: 'Arroz',
  ARR: 'Arroz',
  ARZ: 'Arroz',
  IN: 'Integral',
  INT: 'Integral',
  INTE: 'Integral',
  CAR: 'Carne',
  CARN: 'Carne',
  CRN: 'Carne',
  SLM: 'Salmao',
  SALM: 'Salmao',
  SAL: 'Salmao',
  SML: 'Salmao',
  PEI: 'Peixe',
  PX: 'Peixe',
  VEG: 'Vegetais',
  LEG: 'Legumes',
  LMB: 'Lombo',
  ASSD: 'Assado',
  GRLD: 'Grelhado',
  GRELH: 'Grelhado',
  COZ: 'Cozido',
  NUG: 'Nuggets',
  SENS: 'Sensacoes',
  MICRBM: 'Microbioma',
  EQL: 'Equilibrado',
});

const MINOR_LOWER_WORDS = new Set(['E', 'DE', 'DA', 'DO', 'DAS', 'DOS', 'PARA', 'COM', 'EM', 'A', 'O', 'AS', 'OS']);

function titleCaseToken(token) {
  const lower = token.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * Expande uma linha abreviada de ERP pet shop para uma query humana limpa com peso unitário.
 * Ex.: "GN CAO SENIOR MP FRA&AR IN SC12KG"
 *   -> "Guabi Natural Cao Senior Mini e Pequeno Frango e Arroz Integral 12kg"
 */
export function expandErpForSearch(erpDesc) {
  let s = stripAccents(stripWholesalePackCounts(erpDesc)).trim();
  if (!s) return '';

  // 1. Substituir multipacks, embalagens promocionais e pesos colados (ex.: FD4X2,5KG, CX18X100G, SC12KG, 15KG+1,5KG, 10,1KG (10x1,01))
  s = s.replace(/\b\d+(?:[.,]\d+)?\s*KG\s*\(\s*\d{1,3}\s*[xX×]\s*(\d+(?:[.,]\d+)?)\s*(?:KG|G)?\s*\)/gi, (_, unitVal) => {
    const v = parseDecimal(unitVal);
    const base = toBaseAmount(v, v <= 30 ? 'kg' : 'g');
    const label = formatUnitMeasure(base, 'mass');
    return ` __W_${label}__ `;
  });

  s = s.replace(
    /(^|[^A-Za-z0-9])(?:(?:SC|FD|CX|PCT|DISP|DSP|FARDO|CAIXA|DISPLAY)\s*)?(?:\d{1,3}\s*[xX×]\s*)+(\d+(?:[.,]\d+)?)\s*(KG|KILOS?|GR|G|ML|LT|L)\b/gi,
    (_, lead, valStr, unitStr) => {
      const kind = measureKind(unitStr);
      const base = toBaseAmount(parseDecimal(valStr), unitStr);
      const label = formatUnitMeasure(base, kind);
      return `${lead} __W_${label}__ `;
    }
  );

  s = s.replace(
    /(^|[^A-Za-z0-9])(?:(?:SC|FD|CX|PCT|DISP|DSP|SACO)\s*)?(\d+(?:[.,]\d+)?)\s*(KG|KILOS?|GR|G|ML|LT|L)?\s*\+\s*(\d+(?:[.,]\d+)?)\s*(KG|KILOS?|GR|G|ML|LT|L)\b(?:\s*(?:GRATIS|PROMO))?/gi,
    (_, lead, v1, u1Raw, v2, u2Raw) => {
      const u2 = u2Raw;
      const u1 = u1Raw || u2;
      const kind = measureKind(u2);
      const b1 = toBaseAmount(parseDecimal(v1), u1);
      const b2 = toBaseAmount(parseDecimal(v2), u2);
      const l1 = formatUnitMeasure(b1, kind);
      const lTotal = formatUnitMeasure(b1 + b2, kind);
      return l1 === lTotal ? `${lead} __W_${l1}__ ` : `${lead} __W_${l1}__ __W_${lTotal}__ `;
    }
  );

  s = s.replace(
    /(^|[^A-Za-z0-9])(?:(?:SC|FD|CX|PCT|DISP|DSP|SACO)\s*)?(\d+(?:[.,]\d+)?)\s*(KG|KILOS?|GR|G|ML|LT|L)\b/gi,
    (_, lead, valStr, unitStr) => {
      const kind = measureKind(unitStr);
      const base = toBaseAmount(parseDecimal(valStr), unitStr);
      const label = formatUnitMeasure(base, kind);
      return `${lead} __W_${label}__ `;
    }
  );

  // Se não houve peso explícito com unidade, converte sufixo numérico de sacaria (ex.: "... FRANGO 15" -> "15kg")
  if (!/__W_/.test(s)) {
    s = s.replace(/\b(10|10[.,]1|12|15|20|25)\s*$/, (_, valStr) => {
      const label = formatUnitMeasure(toBaseAmount(parseDecimal(valStr), 'kg'), 'mass');
      return `__W_${label}__`;
    });
  }

  // Remover contagens logísticas residuais como "CX 6UN", "CX C/12", "FD 10UN"
  s = s.replace(/\b(?:CX|FD|DISP|DSP|PCT)\s*(?:C\/\s*|COM\s*)?\d+\s*(?:UN|UND|UNID|UNIDADES)?\b/gi, ' ');

  // 2. Separar conectores de sabores colados ("FRA&AR" -> "FRA e AR", "FRG/SLM" -> "FRG e SLM"), preservando "N&D"
  s = s.replace(/\b([A-Za-z]{2,})\s*&\s*([A-Za-z]{2,})\b/g, '$1 e $2');
  s = s.replace(/\b([A-Za-z]{2,})\s*\/\s*([A-Za-z]{2,})\b/g, '$1 e $2');

  // Limpar pontuação solta preservando marcadores de peso __W_2,5kg__ e N&D
  s = s.replace(/[()[\]{}+*;|]+/g, ' ').replace(/\s+/g, ' ').trim();

  const rawTokens = s.split(' ').filter(Boolean);
  const tokens = rawTokens.map((tok) => {
    const wMatch = tok.match(/^__W_(.+)__$/);
    if (wMatch) return { raw: wMatch[1], upper: wMatch[1].toUpperCase(), isWeight: true };
    const cleaned = tok.replace(/^[.,/-]+|[.,/-]+$/g, '');
    return { raw: cleaned, upper: cleaned.toUpperCase(), isWeight: false };
  }).filter((t) => t.raw.length > 0);

  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i];
    if (cur.isWeight) {
      out.push(cur.raw.toLowerCase());
      continue;
    }

    const u0 = cur.upper;
    const u1 = tokens[i + 1] && !tokens[i + 1].isWeight ? tokens[i + 1].upper : '';
    const u2 = tokens[i + 2] && !tokens[i + 2].isWeight ? tokens[i + 2].upper : '';

    // Frases de 3 tokens
    if (u0 === 'PURINA' && u1 === 'ONE' && u2 === 'PLUS') {
      out.push('Purina ONE Plus');
      i += 2;
      continue;
    }
    if (u0 === 'PURINA' && u1 === 'ONE' && u2 === 'CORE') {
      out.push('Purina ONE');
      i += 2;
      continue;
    }
    if (u0 === 'GDE' && u1 === 'E' && u2 === 'GIG') {
      out.push('Grandes e Gigantes');
      i += 2;
      continue;
    }

    // Frases de 2 tokens
    if (u0 === 'ONE' && u1 === 'PLUS') {
      out.push('Purina ONE Plus');
      i += 1;
      continue;
    }
    if (u0 === 'ONE' && u1 === 'CORE') {
      out.push('Purina ONE');
      i += 1;
      continue;
    }
    if (u0 === 'SPEC' && u1 === 'DOG') {
      out.push('Special Dog');
      i += 1;
      continue;
    }
    if (u0 === 'SPEC' && u1 === 'CAT') {
      out.push('Special Cat');
      i += 1;
      continue;
    }
    if ((u0 === 'P' || u0 === 'PASS') && u1 === 'FORTE') {
      out.push('Passaro Forte');
      i += 1;
      continue;
    }
    if ((u0 === 'TRT' || u0 === 'TRAT') && (u1 === 'URI' || u1 === 'URINARIO')) {
      out.push('Trato Urinario');
      i += 1;
      continue;
    }
    if (u0 === 'GDE' && u1 === 'GIG') {
      out.push('Grandes e Gigantes');
      i += 1;
      continue;
    }
    if (u0 === 'GRAN' && u1 === 'PLUS') {
      out.push('GranPlus');
      i += 1;
      continue;
    }
    if (u0 === 'BAT' && u1 === 'DOCE') {
      out.push('Batata Doce');
      i += 1;
      continue;
    }

    // Remover embalagens de atacado
    if (WHOLESALE_PACK_TOKENS.has(u0)) {
      continue;
    }

    // Siglas de 1 token
    if (Object.hasOwn(SINGLE_TOKEN_EXPANSIONS, u0)) {
      out.push(SINGLE_TOKEN_EXPANSIONS[u0]);
      continue;
    }

    if (u0 === 'N&D') {
      out.push('N&D');
      continue;
    }

    if (out.length > 0 && MINOR_LOWER_WORDS.has(u0)) {
      out.push(u0.toLowerCase());
      continue;
    }

    out.push(titleCaseToken(cur.raw));
  }

  return out.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Gera queries de texto otimizadas para busca VTEX (`ft=...`).
 * Quando o produto é promocional (ex.: 15kg + 1,5kg -> aceita 15kg e 16,5kg),
 * gera uma query para cada peso aceito evitando que o AND do VTEX exija ambos no mesmo título.
 */
export function buildVtexSearchQueries(erpDesc, explicitUnitWeight = '') {
  const expanded = expandErpForSearch(erpDesc);
  if (!expanded) return [];
  const weights = extractUnitWeights(erpDesc, explicitUnitWeight);
  const queries = [];

  if (weights.isPromo && weights.acceptedWeights.length > 1) {
    const [w1, w2] = weights.acceptedWeights;
    const suffix = `${w1} ${w2}`;
    if (expanded.toLowerCase().endsWith(suffix)) {
      const base = expanded.slice(0, expanded.length - suffix.length).trim();
      queries.push(`${base} ${w1}`.trim(), `${base} ${w2}`.trim());
    }
  }
  if (queries.length === 0) {
    queries.push(expanded);
  }

  // 2ª tentativa mais enxuta quando a query expandida tem muitas palavras (evita AND restritivo do VTEX)
  const words = expanded.split(/\s+/).filter(Boolean);
  if (words.length >= 6) {
    const fillerRe = /^(?:e|de|da|do|das|dos|para|com|mini|pequeno|pequena|pequenas|pequenos|medio|media|medias|medios|grande|grandes|gigante|gigantes|racas|raca|todas|super|premium|porte|integral|sem|corante|corantes)$/i;
    const core = words.filter((w, idx) => idx < 2 || /^\d/.test(w) || !fillerRe.test(w));
    const compact = core.slice(0, 6).join(' ').trim();
    if (compact && compact.length >= 4 && !queries.some((q) => q.toLowerCase() === compact.toLowerCase())) {
      queries.push(compact);
    }
  }

  return queries;
}

function extractMeasuresFromTitle(text) {
  const s = stripAccents(text).toLowerCase();
  const amounts = [];
  let kind = null;

  const isLogistics =
    /\b(?:fardo|fardos|caixa|caixas|display|cx\s*\d|fd\s*\d)\b/i.test(s) ||
    /\b\d{1,3}\s*[x×]\s*\d+(?:[.,]\d+)?\s*(?:kg|kilos?|gr|g|ml|lt|l)\b/i.test(s);

  // Promo measures inside candidate title (e.g. "15kg + 1,5kg" or "15 + 3 kg")
  for (const m of s.matchAll(/(\d+(?:[.,]\d+)?)\s*(kg|kilos?|gr|g|ml|lt|l)?\s*\+\s*(\d+(?:[.,]\d+)?)\s*(kg|kilos?|gr|g|ml|lt|l)\b/gi)) {
    const u2 = m[4];
    const u1 = m[2] || u2;
    kind = kind || measureKind(u2);
    const b1 = toBaseAmount(parseDecimal(m[1]), u1);
    const b2 = toBaseAmount(parseDecimal(m[3]), u2);
    if (b1 > 0) amounts.push(b1);
    if (b1 > 0 && b2 > 0) amounts.push(b1 + b2);
  }

  for (const m of s.matchAll(/(?:^|[^a-z0-9x×])(\d+(?:[.,]\d+)?)\s*(kg|kilos?|gr|g|ml|lt|l)\b/gi)) {
    const k = measureKind(m[2]);
    kind = kind || k;
    const b = toBaseAmount(parseDecimal(m[1]), m[2]);
    if (b > 0 && !amounts.includes(b)) amounts.push(b);
  }

  return { amounts, kind, isLogistics };
}

function amountsClose(a, b) {
  if (!a || !b) return false;
  return Math.abs(a - b) <= Math.max(20, Math.round(Math.max(a, b) * 0.02));
}

const SEARCH_STOPWORDS = new Set([
  'racao', 'racoes', 'alimento', 'seca', 'umida', 'umido', 'completo',
  'para', 'com', 'sabor', 'de', 'da', 'do', 'das', 'dos', 'e', 'em', 'as', 'os',
  'porte', 'portes', 'racas', 'raca', 'embalagem', 'pacote',
]);

const GENERIC_LEADING_TOKENS = new Set([
  'petisco', 'petiscos', 'bifinho', 'bifinhos', 'snack', 'snacks',
  'sache', 'saches', 'pate', 'shampoo', 'areia', 'granulado', 'tapete',
  'ossinho', 'palito', 'sticks', 'oral', 'cremoso', 'nuggets',
]);

function significantTokens(text) {
  const s = stripAccents(text)
    .toLowerCase()
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:kg|kilos?|gr|g|ml|lt|l)\b/g, ' ')
    .replace(/\b(?:caes|cao|cachorro|cachorros|canino|caninos)\b/g, 'cao')
    .replace(/\b(?:gatos|gato|felino|felinos)\b/g, 'gato')
    .replace(/\b(?:adultos|adulto)\b/g, 'adulto')
    .replace(/\b(?:filhotes|filhote)\b/g, 'filhote')
    .replace(/\b(?:castrados|castrado)\b/g, 'castrado')
    .replace(/\b(?:pequenos|pequenas|pequeno|pequena)\b/g, 'pequeno')
    .replace(/\b(?:medios|medias|medio|media)\b/g, 'medio')
    .replace(/\b(?:grandes|grande)\b/g, 'grande')
    .replace(/\b(?:gigantes|gigante)\b/g, 'gigante');

  return (s.match(/[a-z0-9&]+/g) || []).filter((t) => t.length >= 2 && !SEARCH_STOPWORDS.has(t));
}

function hasSpeciesOrStageConflict(queryTokens, candidateTokens) {
  const qSet = new Set(queryTokens);
  const cSet = new Set(candidateTokens);

  if (qSet.has('cao') && !qSet.has('gato') && cSet.has('gato') && !cSet.has('cao')) return true;
  if (qSet.has('gato') && !qSet.has('cao') && cSet.has('cao') && !cSet.has('gato')) return true;

  if (qSet.has('filhote') && !qSet.has('adulto') && !qSet.has('senior') && (cSet.has('adulto') || cSet.has('senior')) && !cSet.has('filhote')) {
    return true;
  }
  if (qSet.has('adulto') && !qSet.has('filhote') && cSet.has('filhote') && !cSet.has('adulto')) {
    return true;
  }
  if (qSet.has('senior') && !qSet.has('filhote') && cSet.has('filhote') && !cSet.has('senior')) {
    return true;
  }
  return false;
}

/**
 * Seleciona a melhor variação (SKU) de uma lista de produtos VTEX respeitando:
 * 1. Correspondência exata de GTIN/EAN (quando válido)
 * 2. Correspondência estrita do peso/volume UNITÁRIO esperado (ex.: 4x3kg escolhe 3kg; 15kg nunca escolhe 20kg ou 1kg)
 * 3. Rejeição de fardos/caixas logísticas e conflitos de espécie/fase de vida
 * 4. Seleção da imagem frontal (-1 / frente) sem placeholders
 */
export function selectVtexSku(products, { gtin = '', erpDesc = '', unitWeight = '' } = {}) {
  if (!Array.isArray(products) || products.length === 0) return null;

  const validEan = isValidEan(gtin);
  const cleanEan = validEan ? String(gtin).trim() : '';
  const weightSpec = extractUnitWeights(erpDesc, unitWeight);
  const expanded = expandErpForSearch(erpDesc);
  const queryTokens = significantTokens(expanded);

  let best = null;

  for (const prod of products) {
    const items = Array.isArray(prod?.items) ? prod.items : [];
    for (const sku of items) {
      const skuEan = String(sku?.ean || '').trim();
      const exactEan = Boolean(cleanEan && skuEan === cleanEan);

      const images = selectBestFrontImage(sku?.images || [], cleanEan || skuEan).filter(
        (u) => !isPlaceholderUrl(u)
      );
      if (images.length === 0) continue;

      const skuOwnTitle = [sku?.name, sku?.nameComplete].filter(Boolean).join(' ').trim();
      const fullTitle = (
        sku?.nameComplete ||
        [prod?.productTitle || prod?.productName, sku?.name].filter(Boolean).join(' ')
      ).trim();
      const referenceText = [prod?.brand, prod?.productName, fullTitle].filter(Boolean).join(' ');

      const ownMeasures = extractMeasuresFromTitle(skuOwnTitle);
      const fullMeasures = ownMeasures.amounts.length ? ownMeasures : extractMeasuresFromTitle(fullTitle);

      // Rejeitar fotos de caixa/fardo fechado
      if (ownMeasures.isLogistics || extractMeasuresFromTitle(fullTitle).isLogistics) {
        continue;
      }

      let exactWeight = false;
      if (weightSpec.hasMeasure) {
        if (fullMeasures.kind && fullMeasures.kind !== weightSpec.kind) {
          continue;
        }
        if (fullMeasures.amounts.length > 0) {
          const matchesExpected = fullMeasures.amounts.some((amt) =>
            weightSpec.acceptedAmounts.some((exp) => amountsClose(amt, exp))
          );
          if (!matchesExpected) {
            continue;
          }
          // Se o próprio SKU tiver medida única conflitante (ex.: produto pai diz "1kg a 20kg", mas SKU é "20kg")
          if (ownMeasures.amounts.length > 0) {
            const skuMatches = ownMeasures.amounts.some((amt) =>
              weightSpec.acceptedAmounts.some((exp) => amountsClose(amt, exp))
            );
            if (!skuMatches) continue;
          }
          exactWeight = true;
        } else if (!exactEan && items.length > 1) {
          // Em busca textual com múltiplas variações, exigir comprovação do peso unitário
          continue;
        }
      }

      const candTokens = significantTokens(referenceText);
      if (queryTokens.length > 0 && hasSpeciesOrStageConflict(queryTokens, candTokens)) {
        continue;
      }

      let textRatio = 1;
      if (queryTokens.length > 0) {
        const candSet = new Set(candTokens);
        let hits = 0;
        for (const qt of queryTokens) {
          if (candSet.has(qt)) {
            hits += 1;
          } else {
            for (const ct of candSet) {
              if ((ct.startsWith(qt) || qt.startsWith(ct)) && Math.min(ct.length, qt.length) >= 4) {
                hits += 0.75;
                break;
              }
            }
          }
        }
        textRatio = hits / queryTokens.length;
        if (!exactEan) {
          // Exige que o primeiro token de marca (pulando tipos genéricos como "petisco"/"bifinho"/"sache") bata
          const brandToken = queryTokens.find((t) => !GENERIC_LEADING_TOKENS.has(t)) || queryTokens[0];
          const brandMatched =
            candSet.has(brandToken) ||
            candTokens.some((ct) => ct.startsWith(brandToken) && brandToken.length >= 3);
          const minRatio = exactWeight ? 0.4 : 0.6;
          if (!brandMatched || textRatio < minRatio) continue;
        }
      } else if (!exactEan) {
        continue;
      }

      const score =
        (exactEan ? 1000 : 0) +
        (exactWeight ? 200 : 0) +
        Math.round(textRatio * 100);

      if (!best || score > best.score) {
        best = {
          product: prod,
          sku,
          images,
          title: fullTitle || prod?.productName || '',
          exactEan,
          exactWeight,
          textRatio,
          score,
        };
      }
    }
  }

  return best;
}
