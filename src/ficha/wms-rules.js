// Parser de peso (unitário, total, multipack e promoções), conferência de compatibilidade de fotos
// e motor determinístico da Regra de Separação (WMS)

function norm(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function parseNumber(numStr) {
  const n = parseFloat(String(numStr || '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function toBaseAmount(value, unit) {
  const u = String(unit || '').toLowerCase();
  if (u === 'kg' || u === 'kilo' || u === 'kilos' || u === 'l' || u === 'lt') {
    return Math.round(value * 1000);
  }
  // g, gr, ml
  return Math.round(value);
}

function measuredAmounts(value, unit, count = 1) {
  const amount = toBaseAmount(value, unit);
  const total = amount * count;
  if (/^(ml|lt?)$/i.test(unit)) {
    return {
      unitMl: amount, totalMl: total, unitGrams: 0, totalGrams: 0,
      unitLabel: amount + 'ml', totalLabel: total + 'ml',
    };
  }
  return {
    unitGrams: amount, totalGrams: total,
    unitLabel: formatGrams(amount), totalLabel: formatGrams(total),
  };
}

export function formatGrams(grams) {
  if (!grams || grams <= 0) return '';
  if (grams >= 1000) {
    const kg = grams / 1000;
    const formatted = Number.isInteger(kg) ? String(kg) : String(Number(kg.toFixed(2))).replace('.', ',');
    return `${formatted}kg`;
  }
  return `${grams}g`;
}

/**
 * Extrai informações estruturadas de peso de uma descrição ERP ou título de produto.
 * Suporta:
 *  - Multipacks: "10x1KG", "6x2KG", "15X85G", "5X2,5KG", "11x700GR"
 *  - Embalagens promocionais: "15KG+3KG", "15+3KG", "10,1KG+1KG"
 *  - Peso simples: "10,1KG", "850G", "85GR", "2,5 KG", "7,5kg"
 *
 * Retorna:
 * {
 *   hasWeight: boolean,
 *   isMultipack: boolean,
 *   packCount: number,
 *   isPromo: boolean,
 *   promoBaseGrams: number,
 *   promoBonusGrams: number,
 *   unitMl?: number,
 *   totalMl?: number,
 *   unitGrams: number,
 *   totalGrams: number,
 *   unitLabel: string,
 *   totalLabel: string,
 * }
 */
export function parseWeightInfo(text) {
  const s = norm(text);
  const empty = {
    hasWeight: false,
    isMultipack: false,
    packCount: 1,
    isPromo: false,
    promoBaseGrams: 0,
    promoBonusGrams: 0,
    unitGrams: 0,
    totalGrams: 0,
    unitLabel: '',
    totalLabel: '',
  };
  if (!s) return empty;

  // 1. Multipack: ex. "10x1KG", "15 x 85g", "5X2,5KG", "11x700gr", "10,1KG (10x1,01)"
  const multiMatch = s.match(/\b(\d{1,3})\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(kg|gr|g|ml|lt|l)?\b/i);
  if (multiMatch) {
    const packCount = parseInt(multiMatch[1], 10);
    const val = parseNumber(multiMatch[2]);
    const unit = multiMatch[3] || (val > 0 && val <= 30 ? 'kg' : 'g');
    if (packCount > 0 && val > 0 && (multiMatch[3] || /\(\s*\d{1,3}\s*[x×]\s*\d/.test(s))) {
      return {
        hasWeight: true,
        isMultipack: true,
        packCount,
        isPromo: false,
        promoBaseGrams: 0,
        promoBonusGrams: 0,
        ...measuredAmounts(val, unit, packCount),
      };
    }
  }

  // 2. Promo pack: ex. "15KG+3KG", "15 + 3kg", "15kg + 3kg gratis", "15+3"
  const promoMatch = s.match(
    /\b(\d+(?:[.,]\d+)?)\s*(kg|gr|g)?\s*\+\s*(\d+(?:[.,]\d+)?)\s*(kg|gr|g)\b/i
  );
  if (promoMatch) {
    const baseVal = parseNumber(promoMatch[1]);
    const bonusVal = parseNumber(promoMatch[3]);
    const unit = promoMatch[2] || promoMatch[4];
    const bonusUnit = promoMatch[4] || unit;
    if (baseVal > 0 && bonusVal > 0) {
      const promoBaseGrams = toBaseAmount(baseVal, unit);
      const promoBonusGrams = toBaseAmount(bonusVal, bonusUnit);
      const totalGrams = promoBaseGrams + promoBonusGrams;
      return {
        hasWeight: true,
        isMultipack: false,
        packCount: 1,
        isPromo: true,
        promoBaseGrams,
        promoBonusGrams,
        unitGrams: totalGrams,
        totalGrams,
        unitLabel: `${formatGrams(promoBaseGrams)}+${formatGrams(promoBonusGrams)}`,
        totalLabel: formatGrams(totalGrams),
      };
    }
  }

  // 3. Peso simples: ex. "10,1kg", "850g", "85gr", "2,5 kg"
  const simpleMatch = s.match(/\b(\d+(?:[.,]\d+)?)\s*(kg|gr|g|ml|lt|l)\b/i);
  if (simpleMatch) {
    const val = parseNumber(simpleMatch[1]);
    const unit = simpleMatch[2];
    if (val > 0) {
      return {
        hasWeight: true,
        isMultipack: false,
        packCount: 1,
        isPromo: false,
        promoBaseGrams: 0,
        promoBonusGrams: 0,
        ...measuredAmounts(val, unit),
      };
    }
  }

  return empty;
}

function weightsClose(a, b) {
  if (!a || !b) return false;
  const diff = Math.abs(a - b);
  // Tolerância de 2% (ex.: 1kg vs 1,01kg e 10kg vs 10,1kg)
  return diff <= Math.max(20, Math.round(Math.max(a, b) * 0.02));
}

function extractVariantSignals(text) {
  const s = norm(text);
  return {
    isFilhote: /\b(filhote|filhotes|filh|fht|puppy|kitten)\b/.test(s),
    isAdulto: /\b(adulto|adultos|adult|ad)\b/.test(s),
    isCastrado: /\b(castrado|castrados|cast|sterilized|esterilizado)\b/.test(s),
    isGato: /\b(gato|gatos|cat|cats|felin)\b/.test(s),
    isCao: /\b(cao|caes|dog|dogs|cachorro|canin)\b/.test(s),
  };
}

/**
 * Compara a descrição ERP com o título/URL da foto oficial encontrada na loja.
 * Regras:
 *  - Multipacks (10x1KG, 15X85G, etc.): COMPATÍVEL se a foto corresponder ao peso unitário (1kg, 85g) OU total;
 *    DIVERGENTE se for outro peso (ex.: 10,1kg ou 700g para 10x1KG).
 *  - Promoções (15KG+3KG): COMPATÍVEL se a foto mencionar 15+3 OU 18kg.
 *  - Foto sem peso no título/arquivo: status 'check' ("Conferir peso") em vez de erro bloqueante.
 *  - Também alerta divergências claras de variante (ex.: Filhote vs Adulto, Cão vs Gato, Castrado).
 *
 * Retorna: { status: 'ok' | 'check' | 'mismatch', label: string, details: string[] }
 */
export function checkPhotoCompatibility(erpDesc, photoTitleOrUrl) {
  const erpW = parseWeightInfo(erpDesc);
  const photoW = parseWeightInfo(photoTitleOrUrl);
  const details = [];
  let weightStatus = 'ok';

  if (erpW.hasWeight) {
    if (!photoW.hasWeight) {
      weightStatus = 'check';
      details.push(`Foto sem indicação de peso no título (ERP: ${erpW.isMultipack ? `${erpW.packCount}x${erpW.unitLabel}` : erpW.unitLabel})`);
    } else if (!!erpW.unitMl !== !!photoW.unitMl) {
      weightStatus = 'mismatch';
      details.push('Unidades incompatíveis: massa e volume');
    } else if (erpW.unitMl) {
      if (erpW.unitMl !== photoW.unitMl) {
        weightStatus = 'mismatch';
        details.push('Volume divergente: ' + erpW.unitLabel + ' vs ' + photoW.unitLabel);
      }
    } else if (erpW.isMultipack) {
      const matchesUnit = weightsClose(photoW.unitGrams, erpW.unitGrams) || (!photoW.isMultipack && weightsClose(photoW.totalGrams, erpW.unitGrams));
      const matchesSameMultipack = photoW.isMultipack && weightsClose(photoW.totalGrams, erpW.totalGrams);
      if (!matchesUnit && !matchesSameMultipack) {
        weightStatus = 'mismatch';
        details.push(`Peso divergente: ERP ${erpW.packCount}x${erpW.unitLabel} vs Foto ${photoW.totalLabel}`);
      }
    } else if (erpW.isPromo) {
      const matchesTotal = weightsClose(photoW.totalGrams, erpW.totalGrams);
      const matchesPromoParts =
        photoW.isPromo &&
        weightsClose(photoW.promoBaseGrams, erpW.promoBaseGrams) &&
        weightsClose(photoW.promoBonusGrams, erpW.promoBonusGrams);
      if (!matchesTotal && !matchesPromoParts) {
        weightStatus = 'mismatch';
        details.push(`Peso promocional divergente: ERP ${erpW.unitLabel} (${erpW.totalLabel}) vs Foto ${photoW.totalLabel}`);
      }
    } else {
      if (!weightsClose(photoW.totalGrams, erpW.totalGrams) && !weightsClose(photoW.unitGrams, erpW.totalGrams)) {
        weightStatus = 'mismatch';
        details.push(`Peso divergente: ERP ${erpW.totalLabel} vs Foto ${photoW.totalLabel}`);
      }
    }
  }

  // Conferência de variante (espécie e fase de vida)
  const ev = extractVariantSignals(erpDesc);
  const pv = extractVariantSignals(photoTitleOrUrl);
  let variantMismatch = false;

  if (ev.isFilhote && pv.isAdulto && !pv.isFilhote) {
    variantMismatch = true;
    details.push('Fase divergente: ERP Filhote vs Foto Adulto');
  } else if (ev.isAdulto && !ev.isFilhote && pv.isFilhote && !pv.isAdulto) {
    variantMismatch = true;
    details.push('Fase divergente: ERP Adulto vs Foto Filhote');
  }

  if (ev.isGato && !ev.isCao && pv.isCao && !pv.isGato) {
    variantMismatch = true;
    details.push('Espécie divergente: ERP Gato vs Foto Cão');
  } else if (ev.isCao && !ev.isGato && pv.isGato && !pv.isCao) {
    variantMismatch = true;
    details.push('Espécie divergente: ERP Cão vs Foto Gato');
  }

  if (variantMismatch || weightStatus === 'mismatch') {
    return { status: 'mismatch', label: details[0] || 'Divergência detectada', details };
  }
  if (weightStatus === 'check') {
    return { status: 'check', label: 'Conferir peso', details };
  }
  return { status: 'ok', label: erpW.unitMl ? 'Volume e variante compatíveis' : 'Peso e variante compatíveis', details: [] };
}

const SPECIAL_SEPARATION_BRANDS = [
  { key: 'premier', label: 'Premier' },
  { key: 'golden', label: 'Golden' },
  { key: 'tutano', label: 'Tutano' },
  { key: 'farmina', label: 'Farmina' },
];

/**
 * Classificação 100% determinística da Regra de Separação (WMS):
 *  1. Multipacks, fardos, caixas e displays (\d+x\d+, FD, CX, DISPLAY) -> "Fardos/Pct"
 *  2. Marcas com separação própria (Premier, Golden, Tutano, Farmina) -> "Separação Própria (<Marca>)" (nunca "Padrão")
 *  3. Areias/granulados sanitários avulsos e rações em sacaria >= 10kg (fora das exceções) -> "Padrão"
 *  4. Demais unidades avulsas < 10kg -> "Unidade / Conferir"
 *
 * Retorna: { rule: string, tone: 'blue' | 'amber' | 'green' | 'gray', reason: string, weight: object }
 */
export function classifyWmsRule(description, manufacturer = '') {
  const combined = `${description || ''} ${manufacturer || ''}`;
  const s = norm(combined);
  const weight = parseWeightInfo(description);

  // 1. Multipacks, fardos, caixas e displays -> Fardos/Pct
  const isFardoOrDisplay =
    weight.isMultipack ||
    /\b(fd|fardo|fardos|cx|caixa|caixas|display|dsp)\b/.test(s) ||
    /\b\d{1,3}\s*[x×]\s*\d+/.test(s);

  if (isFardoOrDisplay) {
    return {
      rule: 'Fardos/Pct',
      tone: 'blue',
      reason: weight.isMultipack
        ? `Multipack/fardo identificado (${weight.packCount}×${weight.unitLabel})`
        : 'Embalagem coletiva (fardo/caixa/display)',
      weight,
    };
  }

  // 2. Exceção de marcas com separação própria (Premier, Golden, Tutano, Farmina)
  const matchedBrand = SPECIAL_SEPARATION_BRANDS.find((b) => new RegExp(`\\b${b.key}\\b`, 'i').test(s));
  if (matchedBrand) {
    return {
      rule: `Exceção (${matchedBrand.label})`,
      tone: 'amber',
      reason: `Marca ${matchedBrand.label} possui separação própria (não usar Padrão)`,
      weight,
    };
  }

  // 3. Areias / granulados sanitários avulsos ou sacarias >= 10kg -> Padrão
  const isAreia = /\b(areia|granulado|silica|pipicat|tidy\s*cat|kelcat)\b/.test(s);
  if (isAreia) {
    return {
      rule: 'Padrão',
      tone: 'green',
      reason: 'Areia/granulado sanitário avulso',
      weight,
    };
  }

  if (weight.hasWeight && weight.totalGrams >= 10000) {
    return {
      rule: 'Padrão',
      tone: 'green',
      reason: `Sacaria >= 10kg (${weight.totalLabel})`,
      weight,
    };
  }

  // 4. Demais unidades avulsas < 10kg
  return {
    rule: 'Unidade / Conferir',
    tone: 'gray',
    reason: weight.unitMl ? 'Unidade avulsa (' + weight.unitLabel + ')' : weight.hasWeight
      ? `Unidade avulsa < 10kg (${weight.totalLabel})`
      : 'Unidade avulsa sem peso >= 10kg identificado',
    weight,
  };
}
