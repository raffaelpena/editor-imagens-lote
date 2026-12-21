// Modelo de domínio, importação em lote, geração determinística inicial e exportação CSV para ERP/E-commerce

import { cleanText } from '../core/rules.js';
import { suggestCategory } from './categories.js';
import { classifyWmsRule, parseWeightInfo } from './wms-rules.js';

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

/**
 * Gera a Descrição de Cupom universal (CAIXA ALTA, sem acentos) respeitando `maxChars`
 * com prioridade: Marca + Sublinha diferenciadora -> Diferenciador/Sabor -> Medida unitária no final.
 * Nunca trunca a medida unitária nem corta palavra pela metade quando há tokens válidos.
 */
export function formatErpShortName(sourceText, erpDesc = '', maxChars = DEFAULT_ERP_NAME_LIMIT) {
  const limit = Math.max(10, parseInt(maxChars, 10) || DEFAULT_ERP_NAME_LIMIT);
  const weightSuffix = extractErpWeightSuffix(erpDesc || sourceText);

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
  const budget = weightSuffix ? Math.max(3, limit - weightSuffix.length - 1) : limit;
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
  return cleanText(title)
    .replace(/\s*\((?:fardo|caixa|display|pct|pacote\s+com)[^)]*\)/gi, '')
    .replace(/\b\d{1,3}\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(kg|gr|g|ml|lt|l)\b/gi, (_, val, unit) => {
      const u = unit.toLowerCase() === 'gr' ? 'g' : unit.toLowerCase();
      return `${val.replace('.', ',')} ${u}`;
    })
    .replace(/\b(?:fardo|caixa|display|fd|cx)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Formata o Nome Padrão E-commerce sempre no PESO UNITÁRIO (nunca inclui Fardo/Caixa/NxPeso).
 */
export function buildEcommerceNameFromGrounding(officialTitle, erpDesc) {
  const base = stripPackFromTitle(officialTitle);
  if (base) return base;
  const raw = stripPackFromTitle(expandCommonAbbreviations(erpDesc));
  const oral = raw.match(/^(.*?)\s+(solução oral)\s+(\d+(?:[.,]\d+)?\s*ml)\s*\(([^()]+)\)$/i);
  return titleCasePt(oral ? `${oral[2]} ${oral[1]} com ${oral[4]} ${oral[3]}` : raw);
}

/**
 * Monta uma descrição linear corrida (1 único parágrafo, sem bullets, sem "Categoria: ...")
 * sempre no PESO UNITÁRIO (nunca menciona fardo, caixa, embalagem coletiva ou peso total).
 */
export function buildLinearDescription(ecommerceName, manufacturer, erpDesc, grounding = null) {
  const w = parseWeightInfo(erpDesc);
  const cleanName = stripPackFromTitle(ecommerceName);
  const parts = [];
  const oral = cleanText(erpDesc).match(/^(.*?)\s+solu[cç][aã]o oral\s+(\d+(?:[.,]\d+)?)\s*ml\s*\(([^()]+)\)$/i);
  if (oral) {
    const [, name, volume, substance] = oral;
    parts.push(`${titleCasePt(name)} é apresentado em solução oral com ${substance.toLowerCase()}, em embalagem de ${volume} ml. Para informações sobre indicação e modo de uso, consulte a bula e siga a orientação do médico-veterinário.`);
  }

  if (cleanName && !oral) {
    const unitFormatted = w.unitLabel ? w.unitLabel.replace(/(kg|g)$/i, ' $1') : '';
    const isSache = /\b(sache|sachê)\b/i.test(`${cleanName} ${erpDesc}`);
    const containerWord = isSache ? 'sachê' : 'embalagem';
    const weightPhrase = w.hasWeight && unitFormatted && !cleanName.toLowerCase().includes(unitFormatted.toLowerCase()) ? `em ${containerWord} de ${unitFormatted}` : '';
    parts.push(`${cleanName}${weightPhrase ? ` ${weightPhrase}` : ''}.`);
  }

  if (grounding?.description) {
    // Pega as primeiras 2 frases limpas da descrição real da loja/fabricante (sem inventar dados)
    const sentences = cleanText(grounding.description)
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 25 && !/^(compre|aproveite|confira|frete|entrega)/i.test(s));
    if (sentences.length > 0) {
      parts.push(sentences.slice(0, 2).join(' '));
    }
  } else if (grounding?.attributes && Object.keys(grounding.attributes).length > 0) {
    const attrSummary = Object.entries(grounding.attributes)
      .slice(0, 4)
      .map(([k, v]) => `${k}: ${v}`)
      .join('; ');
    if (attrSummary) parts.push(`Especificações: ${attrSummary}.`);
  }

  return parts
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/\.\s*\./g, '.')
    .trim();
}

export function generateInitialFields(erpDescription, manufacturerHint = '', erpLimit = DEFAULT_ERP_NAME_LIMIT, grounding = null) {
  const raw = cleanText(erpDescription);
  const officialTitle = stripPackFromTitle(grounding?.officialTitle || '');
  const brand = cleanText(grounding?.brand || '') || cleanText(manufacturerHint) || detectManufacturer(raw);

  const ecommerceName = buildEcommerceNameFromGrounding(officialTitle, raw);
  const manufacturer = officialTitle || brand;
  const category = suggestCategory(`${officialTitle} ${raw}`);
  const wms = classifyWmsRule(raw, brand);
  const erpShortName = formatErpShortName(officialTitle || expandCommonAbbreviations(raw), raw, erpLimit);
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
        ? formatErpShortName(nextFields[key], item.erpDescription, erpLimit)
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
 *   COD SIG | GTIN | Descrição ERP
 * Também aceita variações de ordem (GTIN | COD SIG | Descrição) ou separadores (Tab, ;, |).
 */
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
    if (/^(status|cod\s*sig|codigo\s*sig|gtin|ean|produto|descricao|descrição)$/i.test(nonEmpty[0])) {
      continue;
    }

    let codSig = '';
    let gtin = '';
    const descParts = [];

    for (const token of nonEmpty) {
      if (!gtin && EAN_RE.test(token)) {
        gtin = token;
      } else if (!codSig && (SIG_RE.test(token) || (/^[A-Za-z0-9._-]{3,20}$/.test(token) && !/\s/.test(token) && descParts.length === 0 && nonEmpty.length >= 2))) {
        codSig = token;
      } else {
        descParts.push(token);
      }
    }

    const erpDescription = descParts.join(' ').trim();
    if (!codSig && !gtin && !erpDescription) continue;

    rows.push({ codSig, gtin, erpDescription });
  }

  return rows;
}

export function createFichaItem({ codSig = '', gtin = '', erpDescription = '', manufacturer = '', catalogProductId = null }, erpLimit = DEFAULT_ERP_NAME_LIMIT) {
  const fields = generateInitialFields(erpDescription, manufacturer, erpLimit);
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
  const hasPhotoAlert = item.photoStatus === 'mismatch' || item.photoStatus === 'check' || item.photoStatus === 'not_found';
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
