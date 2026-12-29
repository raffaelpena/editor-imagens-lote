import { matchesSkuName, unitTitle, measures, conflictsWithSku } from '../core/sku.js';
// Modelo de domínio, importação em lote, geração determinística inicial e exportação CSV para ERP/E-commerce

import { cleanText } from '../core/rules.js';
import { suggestCategory } from './categories.js';
import { classifyWmsRule } from './wms-rules.js';

export const DEFAULT_ERP_NAME_LIMIT = 20;

const EAN_RE = /^\d{8,14}$/;
const SIG_RE = /^\d{4,8}-\d$/;

const KNOWN_MANUFACTURERS = [
  { re: /\b(purina|cat\s*chow|dog\s*chow|friskies|fancy\s*feast|pro\s*plan|proplan|kanina|tidy\s*cat|one\b|dentalife|beneful)\b/i, name: 'Nestlé Purina' },
  { re: /\b(premier|golden|golden\s*formula|golden\s*special)\b/i, name: 'PremieRpet' },
  { re: /\b(farmina|n&d|cibau|matisse|vet\s*life)\b/i, name: 'Farmina' },
  { re: /\b(tutano|magnus|origens|fórmula\s*natural|formula\s*natural)\b/i, name: 'Adimax' },
  { re: /\b(royal\s*canin)\b/i, name: 'Royal Canin' },
  { re: /\b(whiskas|pedigree|dreamies|cesar|optimum|sheba)\b/i, name: 'Mars Petcare' },
  { re: /\b(gran\s*plus|granplus|guabi|faro|heroi)\b/i, name: 'BRF Pet' },
  { re: /\b(pipicat|kelcat|kelco|keldog|putz)\b/i, name: 'Kelco' },
  { re: /\b(biofresh|special\s*dog|special\s*cat)\b/i, name: 'Special Dog / Hercosul' },
];

export function detectManufacturer(text) {
  const s = String(text || '');
  for (const m of KNOWN_MANUFACTURERS) {
    if (m.re.test(s)) return m.name;
  }
  return '';
}

function titleCasePt(str) {
  const minor = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em', 'para', 'com', 'ao', 'a', 'o']);
  return cleanText(str)
    .toLowerCase()
    .split(/\s+/)
    .map((word, idx) => {
      if (!word) return '';
      if (/^(kg|gr|g|ml|lt|l)$/.test(word)) return word;
      if (/^\d+(?:[.,]\d+)?(kg|g|gr|ml|l)$/i.test(word)) return word.toLowerCase();
      if (/^\d+x\d+(?:[.,]\d+)?(kg|g|gr|ml|l)?$/i.test(word)) return word.toLowerCase();
      if (idx > 0 && minor.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

function expandCommonAbbreviations(desc) {
  return cleanText(desc)
    .replace(/\bAD\b/gi, 'Adultos')
    .replace(/\b(FILH|FHT)\b/gi, 'Filhotes')
    .replace(/\bCAST\b/gi, 'Castrados')
    .replace(/\b(FRG|FRANGO)\b/gi, 'Frango')
    .replace(/\b(CAR|CARNE)\b/gi, 'Carne')
    .replace(/\b(SLM|SML|SALMAO)\b/gi, 'Salmão')
    .replace(/\bARZ\b/gi, 'Arroz')
    .replace(/\bMDGD\b/gi, 'Médio e Grande Porte')
    .replace(/\bMNPQ\b/gi, 'Mini e Pequeno Porte')
    .replace(/\bTDTM\b/gi, 'Todos os Tamanhos')
    .replace(/\bSACHE\b/gi, 'Sachê')
    .replace(/\bPATE\b/gi, 'Patê')
    .replace(/\bSOLUCAO\b/gi, 'Solução')
    .replace(/(\d)\s*(kg|gr|g|ml|lt|l)\b/gi, (_, digit, unit) => digit + ' ' + unit.toLowerCase())
    .replace(/\bCAO\b/gi, 'Cães')
    .replace(/\bGATO\b/gi, 'Gatos')
    .replace(/\s+/g, ' ')
    .trim();
}

function asciiUpper(str) {
  return cleanText(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
}

/**
 * Extrai a medida UNITÁRIA preservada obrigatoriamente no final da Descrição de Cupom.
 * Suporta KG, G/GR, ML, L/LT, UN/UNIDADES e promoções unitárias (15KG+3KG -> 15+3KG).
 * Multipacks (5X3KG, 5X2,5KG, 10X1KG, 15X85G, 3X3KG) -> retorna SOMENTE o peso unitário (3KG, 2,5KG, 1KG, 85G).
 */
export function extractErpWeightSuffix(erpDesc) {
  const s = asciiUpper(erpDesc);
  const mMulti = s.match(/\b(\d{1,3})\s*[X×]\s*(\d+(?:[.,]\d+)?)\s*(KG|GR|G|ML|LT|L|UN|UND|UNIDADES?)\b/);
  if (mMulti) {
    const rawU = mMulti[3];
    const unit = rawU === 'GR' ? 'G' : rawU === 'LT' ? 'L' : rawU.startsWith('UN') ? 'UN' : rawU;
    return `${mMulti[2].replace('.', ',')}${unit}`;
  }
  const mPromo = s.match(/\b(\d+(?:[.,]\d+)?)\s*(KG|GR|G)?\s*\+\s*(\d+(?:[.,]\d+)?)\s*(KG|GR|G)\b/);
  if (mPromo) {
    const u2 = mPromo[4] === 'GR' ? 'G' : mPromo[4];
    return `${mPromo[1].replace('.', ',')}+${mPromo[3].replace('.', ',')}${u2}`;
  }
  const mSimple = s.match(/\b(\d+(?:[.,]\d+)?)\s*(KG|GR|G|ML|LT|L|UN|UND|UNIDADES?)\b/);
  if (mSimple) {
    const rawU = mSimple[2];
    const unit = rawU === 'GR' ? 'G' : rawU === 'LT' ? 'L' : rawU.startsWith('UN') ? 'UN' : rawU;
    return `${mSimple[1].replace('.', ',')}${unit}`;
  }
  return '';
}

const ERP_STOPWORDS = new Set([
  'RACAO', 'RACOES', 'ALIMENTO', 'SECA', 'UMIDA', 'UMIDO', 'COMPLETO', 'BALANCEADO',
  'PARA', 'COM', 'DE', 'DA', 'DO', 'DAS', 'DOS', 'E', 'EM', 'AO', 'A', 'O', 'SABOR',
  'EMBALAGEM', 'PACOTE', 'FARDO', 'FARDOS', 'FD', 'CAIXA', 'CAIXAS', 'CX', 'DISPLAY', 'DSP',
  'SC', 'SACO', 'PORTE', 'PORTES', 'RACAS', 'RACA', 'SAUDAVEL',
  'GRANULADO', 'SANITARIO', 'SANITARIA', 'HIGIENICA', 'HIGIENICO',
  'MICROBIOMA', 'MICRBM', 'EQUILIBRADO', 'EQL', 'DEFENSE', 'ESPECIAL', 'PREMIUM', 'SUPER',
]);

// Remove marca-mãe/fabricante SOMENTE quando houver submarca forte que já identifica o produto
const REDUNDANT_PARENT_BRANDS = [
  { parent: /\bNESTLE\b/g, sub: /.*/ },
  { parent: /\bPURINA\b/g, sub: /\b(ONE|CAT\s+CHOW|DOG\s+CHOW|FRISKIES|PRO\s*PLAN|KANINA|FANCY\s+FEAST|TIDY\s+CATS?|DENTALIFE|BENEFUL)\b/ },
  { parent: /\bKELCO\b/g, sub: /\b(PIPICAT|KELCAT|KELDOG|PUTZ)\b/ },
  { parent: /\bADIMAX\b/g, sub: /\b(MAGNUS|FORMULA\s+NATURAL|ORIGENS|TUTANO)\b/ },
  { parent: /\b(ALISUL|SUPRA)\b/g, sub: /\b(FUNNY\s+BUNNY)\b/ },
];

const ERP_MILD_ABBREV = [
  [/\bTRATO\s+URINARIO\b/g, 'URI'],
  [/\bTRAT\s+URI\b/g, 'URI'],
  [/\bURINARIO\b/g, 'URI'],
  [/\bMINIS?\s+PEQUENOS?\b/g, 'PQ'],
  [/\bMINI\s+PEQUENO\b/g, 'PQ'],
  [/\bMNPQ\b/g, 'PQ'],
  [/\bPEQUENOS?\b/g, 'PQ'],
  [/\bMEDIOS?\s+GRANDES?\b/g, 'RMG'],
  [/\bMDGD\b/g, 'RMG'],
  [/\bTODOS\s+TAMANHOS\b/g, 'TDTM'],
  [/\bFILHOTES?\b/g, 'FILH'],
  [/\bFHT\b/g, 'FILH'],
  [/\bADULTOS?\b/g, 'AD'],
  [/\bCASTRADOS?\b/g, 'CST'],
  [/\bCAST\b/g, 'CST'],
  [/\bESTERILIZADOS?\b/g, 'CST'],
  [/\bSTERILIZED\b/g, 'CST'],
  [/\bULTRALIFE\b/g, 'ULTRA'],
  [/\bFORMULA\b/g, 'FORM'],
  [/\bSPECIAL\b/g, 'SPEC'],
  [/\bSHAMPOO\b/g, 'SHAMP'],
  [/\bCONDICIONADOR\b/g, 'COND'],
  [/\bANTIPULGAS?\b/g, 'ANTIP'],
  [/\bFRANGO\b/g, 'FRG'],
  [/\bSALMAO\b/g, 'SLM'],
  [/\bCARNE\b/g, 'CRN'],
  [/\bPEIXE\b/g, 'PX'],
  [/\bCORDEIRO\b/g, 'CRD'],
  [/\bABOBORA\b/g, 'ABOB'],
  [/\bARROZ\b/g, 'ARZ'],
  [/\bLEITE\b/g, 'LT'],
  [/\bPRETO\b/g, 'PRT'],
  [/\bVERMELHO\b/g, 'VERM'],
  [/\bVERDE\b/g, 'VERD'],
  [/\bSACHE\b/g, 'SCH'],
  [/\bGATOS?\b/g, 'GT'],
  [/\bCAES\b/g, 'CAO'],
  [/\bCHINCHILA\b/g, 'CHINCH'],
];

const ERP_TIGHT_ABBREV = [
  [/\bPREMIER\b/g, 'PREM'],
  [/\bPASSARO\b/g, 'P'],
  [/\bULTRA\b/g, 'ULT'],
  [/\bSHAMP\b/g, 'SH'],
  [/\bTAPETE\b/g, 'TAP'],
  [/\bSEMENTES?\b/g, 'SEM'],
  [/\bGIRASSOL\b/g, 'GIR'],
  [/\bCHINCH\b/g, 'CHIN'],
  [/\bMILHO\b/g, 'MIL'],
  [/\bWILD\b/g, ''],
  [/\bAD\b/g, ''],
  [/\bCST\b/g, ''],
  [/\bGT\b/g, ''],
  [/\bCAO\b/g, ''],
];

// LT e PET antes de um volume descrevem a embalagem de venda.
function presentation(desc, officialTitle = '') {
  const raw = unitTitle(desc)
    .replace(/\bgarrafa\s+pet\b/gi, 'PET')
    .replace(/(\d+(?:[.,]\d+)? (?:ml|l))\s+(lata|pet)$/i, '$2 $1')
    .replace(/^(?:energ[eé]tico (?=monster\b)|ch[aá] (?=matte le[aã]o\b))/i, '');
  const tea = raw.match(/^matte le[aã]o (.+?) (\d+(?:[.,]\d+)? (?:ml|l))$/i);
  if (tea && !/\b(pet|lata|lt)\b/i.test(tea[1])) {
    const flavor = titleCasePt(tea[1].replace(/guarana\b/i, 'Guaraná'));
    return {
      name: 'Chá Matte Leão ' + flavor + ' ' + tea[2],
      description: 'O chá Matte Leão vem na versão ' + flavor + '. Cada embalagem contém ' + tea[2] + '.',
      coupon: asciiUpper('Matte Leão ' + flavor),
    };
  }
  const drink = raw.match(/^(.+?)\s+(lt|lata|pet)\s+(\d+(?:[.,]\d+)? (?:ml|l))$/i);
  if (drink) {
    const [, baseName, pack, size] = drink;
    let name = baseName;
    // Só estende a variante se o título mantiver a sequência inteira do ERP.
    if (officialTitle && matchesSkuName(raw, officialTitle) && !conflictsWithSku(raw, officialTitle)) {
      const candidate = unitTitle(officialTitle)
        .replace(/^(energ[eé]tico|ch[aá])\s+/i, '')
        .replace(/\d+(?:[.,]\d+)? (ml|l)\b|\b(garrafa|pet|lata|lt)\b/gi, ' ')
        .replace(/\s+/g, ' ').trim();
      if (asciiUpper(candidate).startsWith(asciiUpper(baseName) + ' ')) name = candidate;
    }
    const brand = titleCasePt(name.replace(/\bLEAO\b/gi, 'Leão').replace(/GUARANA\b/i, 'Guaraná'));
    const type = /^monster\b/i.test(brand) ? 'Energético ' : /^matte leão\b/i.test(brand) ? 'Chá ' : '';
    const container = /^pet$/i.test(pack) ? 'Garrafa PET' : 'Lata';
    const product = type + brand;
    const intro = type.startsWith('Chá')
      ? brand.replace(/^Matte Leão (.+)$/i, 'O chá Matte Leão vem na versão $1')
      : type ? brand.replace(/^Monster (.+)$/i, 'O energético Monster vem na versão $1') : product;
    return {
      name: product + ' ' + container + ' ' + size,
      description: intro + '. A ' + (container === 'Lata' ? 'lata' : 'garrafa PET') + ' contém ' + size + '.',
      coupon: asciiUpper(name),
    };
  }
  const oral = raw.match(/^(.+?)\s+solu[cç][aã]o oral\s+(\d+(?:[.,]\d+)? ml)(?:\s*\(([^()]+)\))?$/i);
  if (oral) {
    const [, brand, size, ingredient] = oral;
    const formula = ingredient ? ' com ' + ingredient.toLowerCase() : '';
    return {
      name: titleCasePt('Solução Oral ' + brand + formula + ' ' + size),
      description: titleCasePt(brand) + ' é uma solução oral' + formula + '. Cada embalagem contém ' + size + '.',
      coupon: asciiUpper(brand + ' ' + (ingredient || 'SOL ORAL')),
    };
  }
  return null;
}

function compactVariant(text, budget) {
  if (text.length <= budget) return text;
  const tokens = text.replace(/\bULTRA\b/g, 'UL').replace(/STRAWBERRY/g, 'STR')
    .replace(/DIPIRONA/g, 'DIP').replace(/GUARANA/g, 'GUA').split(' ');
  while (tokens.join(' ').length > budget) {
    const longest = tokens.reduce((a, b) => a.length >= b.length ? a : b);
    if (longest.length <= 1) return tokens.join('').slice(0, budget);
    tokens[tokens.indexOf(longest)] = longest.slice(0, -1);
  }
  return tokens.join(' ');
}

/**
 * Gera a Descrição de Cupom universal (CAIXA ALTA, sem acentos) respeitando `maxChars`
 * com prioridade: Marca + Sublinha diferenciadora -> Diferenciador/Sabor -> Medida unitária no final.
 * Nunca trunca a medida unitária nem corta palavra pela metade quando há tokens válidos.
 */
export function formatErpShortName(sourceText, erpDesc = '', maxChars = DEFAULT_ERP_NAME_LIMIT) {
  const limit = Math.max(10, parseInt(maxChars, 10) || DEFAULT_ERP_NAME_LIMIT);
  const weightSuffix = extractErpWeightSuffix(erpDesc || sourceText);

  const unit = presentation(erpDesc || sourceText, sourceText);
  if (weightSuffix.length >= limit - 1) return weightSuffix.slice(0, limit);
  if (unit && weightSuffix) {
    return compactVariant(unit.coupon, limit - weightSuffix.length - 1) + ' ' + weightSuffix;
  }

  const stripWeightsAndPunct = (txt) =>
    asciiUpper(txt)
      .replace(/\b\d{1,3}\s*[X×]\s*\d+(?:[.,]\d+)?\s*(KG|GR|G|ML|LT|L|UN|UND|UNIDADES?)\b/g, ' ')
      .replace(/\b\d+(?:[.,]\d+)?\s*(KG|GR|G)?\s*\+\s*\d+(?:[.,]\d+)?\s*(KG|GR|G)\b/g, ' ')
      .replace(/\b\d+(?:[.,]\d+)?\s*(KG|GR|G|ML|LT|L|UN|UND|UNIDADES?)\b/g, ' ')
      .replace(/\b(FD|CX|FARDO|FARDOS|CAIXA|CAIXAS|DISPLAY|DSP|SC)\b/g, ' ')
      .replace(/[()®™&,+.-]+/g, ' ')
      .replace(/\//g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  // Mescla sublinha do ERP (ex.: CORE, PLUS, NATTU) se não estiver no sourceText
  let core = stripWeightsAndPunct(sourceText || erpDesc);
  if (!core) core = stripWeightsAndPunct(erpDesc);

  const erpUpper = stripWeightsAndPunct(erpDesc);
  if (/\bONE\s+CORE\b/.test(erpUpper) && /\bONE\b/.test(core) && !/\bCORE\b/.test(core)) {
    core = core.replace(/\bONE\b/, 'ONE CORE');
  } else if (/\bONE\s+PLUS\b/.test(erpUpper) && /\bONE\b/.test(core) && !/\bPLUS\b/.test(core)) {
    core = core.replace(/\bONE\b/, 'ONE PLUS');
  }

  // Remove fabricante/marca-mãe redundante apenas quando submarca forte estiver presente
  for (const rule of REDUNDANT_PARENT_BRANDS) {
    if (rule.sub.test(core)) {
      core = core.replace(rule.parent, ' ');
    }
  }
  core = core.replace(/\s+/g, ' ').trim();

  const joinWithWeight = (c) => {
    const cleanCore = c.replace(/\s+/g, ' ').trim();
    if (!weightSuffix) return cleanCore;
    if (!cleanCore) return weightSuffix;
    return `${cleanCore} ${weightSuffix}`;
  };

  // Passo 1: remover palavras genéricas (RACAO, ALIMENTO, PARA, SABOR, etc.)
  core = core
    .split(' ')
    .filter((t) => t && !ERP_STOPWORDS.has(t))
    .join(' ');

  let candidate = joinWithWeight(core);
  if (candidate.length <= limit) return candidate;

  // Passo 2: abreviações padrão pet (mantendo marca + sublinha + diferenciador + sabor)
  for (const [re, repl] of ERP_MILD_ABBREV) {
    core = core.replace(re, repl).replace(/\s+/g, ' ').trim();
    candidate = joinWithWeight(core);
    if (candidate.length <= limit) return candidate;
  }

  // Passo 3: abreviações mais compactas (para limites curtos como 20 chars)
  for (const [re, repl] of ERP_TIGHT_ABBREV) {
    core = core.replace(re, repl).replace(/\s+/g, ' ').trim();
    candidate = joinWithWeight(core);
    if (candidate.length <= limit) return candidate;
  }

  // Passo 4: encaixar o máximo de tokens inteiros sem cortar palavra pela metade e preservando o sufixo unitário
  const budget = weightSuffix ? Math.max(0, limit - weightSuffix.length - 1) : limit;
  const words = core.split(' ').filter(Boolean);
  const picked = [];
  for (const w of words) {
    const next = picked.length ? `${picked.join(' ')} ${w}` : w;
    if (next.length <= budget) {
      picked.push(w);
    }
  }
  const finalCore = picked.length ? picked.join(' ') : words[0]?.slice(0, budget) || '';
  return joinWithWeight(finalCore).slice(0, limit).trim();
}

/**
 * Remove qualquer menção a fardo/caixa/multiplicador NxPeso de um título, mantendo somente o peso unitário.
 */
export function stripPackFromTitle(title) {
  return unitTitle(cleanText(title))
    .replace(/\s*\((?:fardo|caixa|display|pct|pacote\s+com)[^)]*\)/gi, '')
    .replace(/\b(?:fardo|caixa|display|fd|cx)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Formata o Nome Padrão E-commerce sempre no PESO UNITÁRIO (nunca inclui Fardo/Caixa/NxPeso).
 */
export function buildEcommerceNameFromGrounding(officialTitle, erpDesc) {
  const unit = presentation(erpDesc, officialTitle);
  if (unit) return unit.name;
  const base = stripPackFromTitle(officialTitle);
  if (base) {
    const size = extractErpWeightSuffix(erpDesc);
    if (size && !measures(base).length && measures(erpDesc).length) {
      return base + ' ' + size.toLowerCase().replace(/(kg|g|ml|l)$/, ' $1');
    }
    return base;
  }
  const raw = stripPackFromTitle(expandCommonAbbreviations(erpDesc));
  return titleCasePt(raw);
}

function isMedical(raw) {
  return /solu[cç][aã]o oral|veterin[aá]ri|dipirona|comprimido|medicamento|antipulgas|verm[ií]fugo|injet[aá]vel|\d+\s*mg\b/i.test(raw);
}

function isProductFact(text) {
  return !/compre|aproveite|experimente|confira|frete|entrega|ideal para|sabor marcante|qualidade|refrescante|perfeito para|melhor escolha|seu dia|benefícios incríveis|caixa|fardo|display|\bcx\b|\d+\s*(?:x|un\b|unidades|latas|garrafas)|peso total|https?:|[!?]/i.test(text);
}

/**
 * Monta uma descrição linear corrida (1 único parágrafo, sem bullets, sem "Categoria: ...")
 * sempre no PESO UNITÁRIO (nunca menciona fardo, caixa, embalagem coletiva ou peso total).
 */
export function buildLinearDescription(ecommerceName, manufacturer, erpDesc, grounding = null) {
  const unit = presentation(erpDesc, grounding?.officialTitle);
  const cleanName = stripPackFromTitle(ecommerceName);
  const size = extractErpWeightSuffix(erpDesc).toLowerCase().replace(/(kg|g|ml|l)$/, ' $1');
  const parts = [];
  if (unit) {
    parts.push(unit.description);
  } else if (cleanName && size && !size.includes('+') && !size.endsWith('un')) {
    const product = cleanName.replace(/\s+\d+(?:[.,]\d+)? (kg|g|ml|l)$/i, '');
    const pack = /\bsach[eê]/i.test(product) ? 'sachê' : 'embalagem';
    parts.push(product + '. Cada ' + pack + ' contém ' + size + '.');
  } else if (cleanName) {
    parts.push(cleanName + '.');
  }

  // Não reproduzir posologia ou indicações de texto livre de varejistas.
  if (isMedical(erpDesc)) return parts.join(' ');
  if (grounding?.description) {
    // Pega as primeiras 2 frases limpas da descrição real da loja/fabricante (sem inventar dados)
    const sentences = cleanText(grounding.description)
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(s => s.length >= 18 && isProductFact(s))
      .filter(s => measures(s).every(m => measures(erpDesc).includes(m)))
      .map(s => s.endsWith('.') ? s : s + '.');
    const seen = new Set(parts.join(' ').split(/(?<=\.)\s+/).map(asciiUpper));
    for (const sentence of sentences) {
      const key = asciiUpper(sentence);
      if (seen.has(key)) continue;
      seen.add(key);
      parts.push(sentence);
      if (parts.length === 3) break;
    }
  }
  if (parts.length === 1 && grounding?.attributes) {
    for (const [key, prefix] of [['Sabor', 'O sabor informado é'], ['Material', 'O material é'], ['Cor', 'A cor é']]) {
      const value = cleanText(grounding.attributes[key]);
      if (value && !asciiUpper(cleanName).includes(asciiUpper(value))) parts.push(prefix + ' ' + value + '.');
      if (parts.length >= 3) break;
    }
  }

  return parts
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/\.\s*\./g, '.')
    .trim();
}

// A descrição de origem continua intacta. A referência comercial pode vir do
// título e da quantidade do mesmo GTIN, inclusive quando não há foto.
export function productReference(erpDescription, grounding) {
  if (cleanText(erpDescription)) return cleanText(erpDescription);
  let title = stripPackFromTitle(grounding?.officialTitle);
  if (!title) return '';
  const quantity = unitTitle(grounding?.attributes?.Quantidade).match(/\b\d+(?:[.,]\d+)? (?:kg|g|ml|l)\b/);
  if (quantity && !measures(title).length) title += ' ' + quantity[0];
  const brand = cleanText(grounding?.brand);
  if (/^ch[aá] ma[t]+e matte le[aã]o /i.test(title)) {
    title = title.replace(/^ch[aá] ma[t]+e /i, '');
  } else if (asciiUpper(brand) === 'MATTE LEAO' && /^ch[aá] ma[t]+e /i.test(title)) {
    title = title.replace(/^ch[aá] ma[t]+e (?:com )?/i, 'Matte Leão ');
  } else if (/^ch[aá] (?:pronto )?le[aã]o\b/i.test(title)) {
    title = title.replace(/^ch[aá] (?:pronto )?le[aã]o\b/i, 'Matte Leão');
  } else if (brand && !asciiUpper(title).includes(asciiUpper(brand))) {
    title = brand + ' ' + title;
  }
  return title.replace(/\s+(\d+(?:[.,]\d+)? (?:ml|l))\s+(pet|lata)\s+(.+)$/i, ' $3 $2 $1');
}

function categoryFor(raw, unit) {
  if (!raw) return '';
  const key = asciiUpper(raw);
  if (/\b(CHA|MATTE LEAO)\b/.test(key)) return 'Bebidas > Chás';
  if (/\b(ENERGETICO|MONSTER)\b/.test(key)) return 'Bebidas > Energéticos';
  if (/\b(SUCO|REFRIGERANTE|ISOTONICO)\b/.test(key)) return 'Bebidas > Outras bebidas';
  if (unit) return '';
  if (suggestCategory(raw) === 'Cães > Rações > Ração Seca' && !/\b(CAO|CAES|DOG|RACAO|CANINO)\b/.test(key) && !detectManufacturer(raw)) return '';
  return suggestCategory(raw);
}

export function savedProductData(item) {
  if (item.grounding?.officialTitle) return item.grounding;
  if (!item.gtin || !item.photoTitle || item.photoStatus !== 'ok' || item.photoEvidence === 'review') return null;
  if (!/\(EAN\)$|^Open(?:Pet)?FoodFacts$/.test(item.photoSource)) return null;
  return { officialTitle: item.photoTitle, source: item.photoSource };
}

export function restoreMissingFields(item, limit, grounding = savedProductData(item)) {
  if (item.erpDescription || !grounding?.officialTitle) return false;
  item.grounding = grounding;
  const fields = generateInitialFields('', '', limit, grounding);
  for (const key of ['manufacturer','ecommerceName','erpShortName','linearDescription']) {
    if (item[key] || item.lockedFields?.[key]) continue;
    item[key] = fields[key];
  }
  if (!item.lockedFields?.category && (!item.category || (fields.category && !item.category.startsWith('Bebidas')))) {
    item.category = fields.category;
  }
  if (/ausência de descrição ERP|sem descrição ERP|falta de descrição ERP/i.test(item.aiConflictAlert)) item.aiConflictAlert = '';
  return true;
}

export function generateInitialFields(erpDescription, manufacturerHint = '', erpLimit = DEFAULT_ERP_NAME_LIMIT, grounding = null) {
  const raw = productReference(erpDescription, grounding);
  const unit = presentation(raw);
  const sizes = measures(raw);
  const title = stripPackFromTitle(grounding?.officialTitle || '');
  const reference = productReference('', grounding);
  const wrongSize = sizes.length && measures(reference).some(m => !sizes.includes(m));
  const fromCatalog = raw && raw === productReference('', grounding);
  if (wrongSize || conflictsWithSku(raw, title) || (!fromCatalog && unit && title && !matchesSkuName(raw, reference))) grounding = null;
  const officialTitle = grounding ? title : '';
  const brand = cleanText(grounding?.brand || '') || cleanText(manufacturerHint) || detectManufacturer(raw);

  const ecommerceName = buildEcommerceNameFromGrounding(fromCatalog ? '' : officialTitle, raw);
  const manufacturer = officialTitle || brand || (unit ? ecommerceName : '');
  const category = categoryFor(cleanText(officialTitle + ' ' + raw), unit);
  const wms = classifyWmsRule(erpDescription, brand);
  const erpShortName = formatErpShortName((!fromCatalog && officialTitle) || expandCommonAbbreviations(raw), raw, erpLimit);
  const linearDescription = buildLinearDescription(ecommerceName, manufacturer, raw, grounding);

  return {
    ecommerceName,
    manufacturer,
    erpShortName,
    category,
    linearDescription,
    wmsRule: wms.rule,
    wmsTone: wms.tone,
    wmsReason: wms.reason,
  };
}

// Usado na Edge Function e no cliente (inclusive com versões antigas da função).
export function validateAiFields(result, raw, limit, grounding = null) {
  const local = generateInitialFields(raw, '', limit, grounding);
  raw = productReference(raw, grounding);
  const unit = presentation(raw);
  const desc = cleanText(result.descricao_linear).replace(/\s+/g, ' ');
  const sentences = desc.split(/(?<=[.!?])\s+/);
  const valid = text => !!text && !/\b(cx|fd|fardo|caixa|display|total)\b|\d+\s*(?:x|un\b|unidades|latas|garrafas)/i.test(text)
    && measures(raw).every(m => measures(text).includes(m))
    && measures(text).every(m => measures(raw).includes(m))
    && (!unit || matchesSkuName(raw, text));
  const medical = isMedical(raw);
  const evidence = asciiUpper([raw, local.linearDescription, grounding?.description].join(' '));
  const supported = !unit || asciiUpper(desc).split(/[^A-Z0-9]+/).every(word =>
    word.length < 4 || evidence.includes(word) || /^(SABOR|VERSAO|APRESENTACAO|APRESENTADO|CONTEM|CADA|PRODUTO|EMBALAGEM|LINHA|VENDIDO|UNIDADE|BEBIDA)$/.test(word));
  const goodCopy = !medical && supported && valid(desc) && sentences.length >= 2 && sentences.length <= 4
    && isProductFact(desc) && new Set(sentences.map(asciiUpper)).size === sentences.length
    && (!unit || (/garrafa PET/i.test(unit.name) ? /pet/i : /lata/i.test(unit.name) ? /lata/i : /embalagem/i).test(desc));
  return {
    ...result,
    categoria: !raw || unit || local.category.startsWith('Bebidas') ? local.category : result.categoria,
    nome_ecommerce: medical || unit || !valid(result.nome_ecommerce) ? local.ecommerceName : result.nome_ecommerce,
    nome_fabricante: grounding?.officialTitle || medical || !valid(result.nome_fabricante)
      ? local.manufacturer : result.nome_fabricante,
    nome_erp: medical || unit ? local.erpShortName : formatErpShortName(result.nome_erp || local.erpShortName, raw, limit),
    descricao_linear: goodCopy ? desc : local.linearDescription,
  };
}

/**
 * Aplica metadados reais (grounding) ou retorno de IA a um item respeitando campos editados manualmente (lockedFields).
 */
export function applyFieldsToItem(item, nextFields, erpLimit = DEFAULT_ERP_NAME_LIMIT, { respectLocks = true } = {}) {
  const locks = item.lockedFields || {};
  const updatable = ['ecommerceName', 'manufacturer', 'erpShortName', 'category', 'linearDescription'];
  for (const key of updatable) {
    if (respectLocks && locks[key]) continue;
    if (typeof nextFields[key] === 'string' && nextFields[key].trim()) {
      item[key] = key === 'erpShortName'
        ? formatErpShortName(presentation(item.erpDescription) && item.grounding?.officialTitle || nextFields[key], productReference(item.erpDescription, item.grounding), erpLimit)
        : nextFields[key].trim();
    }
  }
  // WMS permanece 100% determinístico!
  const wms = classifyWmsRule(item.erpDescription, item.manufacturer);
  item.wmsRule = wms.rule;
  item.wmsTone = wms.tone;
  item.wmsReason = wms.reason;
  return item;
}

/**
 * Faz o parse de linhas coladas do Excel/planilha no formato:
 *   COD SIG | GTIN | Descrição ERP [| URL Página]
 * Também aceita variações de ordem (GTIN | COD SIG | Descrição), 5 colunas com fonte antes da URL,
 * ou separadores (Tab, ;, |).
 */
const SOURCE_COLUMN_HINT_RE = /^(?:petz|petlove|cobasi|quatree\s+oficial|american\s+pet|dr\.?\s*hato|polipet|agrosolo|atacad[aã]o|farm[aá]cia\s+indiana|dog'?s?\s*day|shop\s*c[aã]o|empire\s+pet|lupi\s+pet|savegnago|bistek|granplus|biofresh|purina)$/i;

export function parseBatchFichaLines(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const rows = [];

  for (const rawLine of lines) {
    const line = cleanText(rawLine);
    if (!line) continue;

    let parts;
    if (line.includes('\t')) {
      parts = line.split('\t').map(cleanText);
    } else if (line.includes(';')) {
      parts = line.split(';').map(cleanText);
    } else if (line.includes('|')) {
      parts = line.split('|').map(cleanText);
    } else {
      parts = [line];
    }

    const nonEmpty = parts.filter(Boolean);
    if (nonEmpty.length === 0) continue;

    // Pular cabeçalhos comuns
    if (/^(status|cod[\s_]*sig|codigo[\s_]*sig|gtin|ean|produto|descricao|descrição)$/i.test(nonEmpty[0])) {
      continue;
    }

    let codSig = '';
    let gtin = '';
    const photoPageUrls = [];
    const descParts = [];

    for (const token of nonEmpty) {
      if (nonEmpty.length >= 2 && /^[—–-]+$/.test(token)) {
        continue;
      }
      if (/^https?:\/\/\S+$/i.test(token)) {
        if (!photoPageUrls.includes(token)) photoPageUrls.push(token);
      } else if (!gtin && EAN_RE.test(token)) {
        gtin = token;
      } else if (!codSig && (SIG_RE.test(token) || (/^[A-Za-z0-9._-]{3,20}$/.test(token) && !/\s/.test(token) && descParts.length === 0 && nonEmpty.length >= 2))) {
        codSig = token;
      } else if (codSig && !gtin && descParts.length === 0 && nonEmpty.length >= 3 && /^\d{3,7}$/.test(token)) {
        gtin = token;
      } else {
        descParts.push(token);
      }
    }

    const photoPageUrl = photoPageUrls[0] || '';

    // Se a linha trouxe URL de referência + coluna de nome da loja (ex.: 5 colunas), remove a coluna da loja da descrição ERP
    if (photoPageUrl && descParts.length >= 2 && SOURCE_COLUMN_HINT_RE.test(descParts[descParts.length - 1])) {
      descParts.pop();
    }

    const erpDescription = descParts.join(' ').trim();
    if (!codSig && !gtin && !erpDescription) continue;

    rows.push({ codSig, gtin, erpDescription, photoPageUrl, photoPageUrls });
  }

  return rows;
}

export function createFichaItem({ codSig = '', gtin = '', erpDescription = '', manufacturer = '', catalogProductId = null, photoPageUrl = '', photoPageUrls = [] }, erpLimit = DEFAULT_ERP_NAME_LIMIT) {
  const fields = generateInitialFields(erpDescription, manufacturer, erpLimit);
  const cleanUrls = Array.isArray(photoPageUrls)
    ? photoPageUrls.map(cleanText).filter(Boolean)
    : [];
  const primaryPageUrl = cleanText(photoPageUrl) || cleanUrls[0] || '';
  if (primaryPageUrl && !cleanUrls.includes(primaryPageUrl)) cleanUrls.unshift(primaryPageUrl);
  return {
    id: typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `ficha_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    codSig: cleanText(codSig),
    gtin: cleanText(gtin),
    erpDescription: cleanText(erpDescription),
    catalogProductId: catalogProductId || null,
    ...fields,
    // Foto (metadados leves persistidos; Blob/File fica apenas na sessão para não lotar IndexedDB)
    photoStatus: 'pending', // 'pending' | 'searching' | 'ok' | 'check' | 'mismatch' | 'not_found'
    photoSource: '',
    photoTitle: '',
    photoUrl: '',
    photoPageUrl: primaryPageUrl,
    photoPageUrls: cleanUrls,
    photoWidth: 0,
    photoHeight: 0,
    photoCompatLabel: '',
    photoCompatDetails: [],
    photoCandidates: [],
    photoCandidateIndex: 0,
    grounding: null,
    aiConflictAlert: '',
    lockedFields: {},
    sentToEditor: false,
    updatedAt: new Date().toISOString(),
  };
}

export function getItemOverallStatus(item, erpLimit = DEFAULT_ERP_NAME_LIMIT) {
  const overLimit = (item.erpShortName || '').length > erpLimit;
  const hasPhotoAlert = ['mismatch', 'check', 'not_found', 'lookup_failed'].includes(item.photoStatus);
  const hasConflictAlert = Boolean(item.aiConflictAlert);
  if (overLimit || hasPhotoAlert || hasConflictAlert) return 'alert';
  const hasTexts = Boolean(item.ecommerceName && item.erpShortName && item.category && item.linearDescription);
  if (hasTexts && item.photoStatus === 'ok') return 'ready';
  return 'pending';
}

function csvCell(val) {
  return `"${String(val ?? '').replace(/"/g, '""')}"`;
}

/**
 * Exporta todas as fichas em CSV UTF-8 com BOM e separador ";" (abre direto no Excel brasileiro).
 */
export function buildFichaCsv(items) {
  const header = [
    'COD SIG',
    'GTIN',
    'Descrição ERP Original',
    'Nome Padrão E-commerce',
    'Nome Fabricante',
    'Descrição de Cupom',
    'Chars Cupom',
    'Categoria',
    'Descrição Linear',
    'Regra WMS',
    'Status Foto',
    'URL Foto',
  ];
  const lines = [header.map(csvCell).join(';')];
  for (const it of items) {
    lines.push(
      [
        it.codSig,
        it.gtin,
        it.erpDescription,
        it.ecommerceName,
        it.manufacturer,
        it.erpShortName,
        (it.erpShortName || '').length,
        it.category,
        it.linearDescription,
        it.wmsRule,
        it.photoCompatLabel || it.photoStatus,
        it.photoUrl,
      ]
        .map(csvCell)
        .join(';')
    );
  }
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * Gera o relatório CSV de download de fotos por Código SIG (UTF-8 BOM, separador ";"),
 * compatível com o padrão do script `baixar_faltantes_sig.py` (BAIXADA vs PENDENTE_MANUAL).
 */
export function buildDownloadReportCsv(items, sessionPhotoIds = null) {
  const header = [
    'COD_SIG',
    'GTIN',
    'DESCRICAO',
    'STATUS',
    'ORIGEM',
    'URL_IMAGEM',
    'URL_PAGINA_MANUAL',
    'DETALHE',
  ];
  const lines = [header.map(csvCell).join(';')];
  for (const it of items) {
    const hasPhoto = Boolean(it.photoUrl || (sessionPhotoIds && sessionPhotoIds.has(it.id)));
    const downloaded = hasPhoto && ['ok', 'check'].includes(it.photoStatus);
    const status = downloaded ? 'BAIXADA' : 'PENDENTE_MANUAL';
    const fileLabel = `${(it.codSig || it.gtin || 'produto').replace(/[^A-Za-z0-9._-]+/g, '_')}.jpg`;
    const dims = it.photoWidth && it.photoHeight ? ` (${it.photoWidth}x${it.photoHeight})` : '';
    const detail = downloaded
      ? `${fileLabel}${dims}${it.photoStatus === 'check' ? ' — conferir' : ''}`
      : it.photoCompatDetails?.[0] || it.photoCompatLabel || 'Pendente manual; abrir link no navegador.';
    lines.push(
      [
        it.codSig || '',
        it.gtin || '',
        it.erpDescription || it.ecommerceName || '',
        status,
        it.photoSource || '-',
        it.photoUrl || '',
        it.photoPageUrl || '',
        detail,
      ]
        .map(csvCell)
        .join(';')
    );
  }
  return '\uFEFF' + lines.join('\r\n');
}
