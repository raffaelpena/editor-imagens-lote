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
 * Extrai o sufixo de peso UNITÁRIO preservado obrigatoriamente no final do Nome Curto ERP.
 * - Multipacks (5X3KG, 5X2,5KG, 10X1KG, 15X85G, 6X2KG) -> retorna SOMENTE o peso unitário (3KG, 2,5KG, 1KG, 85G, 2KG).
 * - Embalagens promocionais unitárias (15KG+3KG) -> mantidas como 15KG+3KG.
 * - Peso simples (10,1KG, 850G) -> mantido como 10,1KG, 850G.
 */
export function extractErpWeightSuffix(erpDesc) {
  const s = asciiUpper(erpDesc);
  const mMulti = s.match(/\b(\d{1,3})\s*[X×]\s*(\d+(?:[.,]\d+)?)\s*(KG|GR|G|ML|LT|L)\b/);
  if (mMulti) {
    const unit = mMulti[3] === 'GR' ? 'G' : mMulti[3];
    return `${mMulti[2].replace('.', ',')}${unit}`;
  }
  const mPromo = s.match(/\b(\d+(?:[.,]\d+)?)\s*(KG|GR|G)?\s*\+\s*(\d+(?:[.,]\d+)?)\s*(KG|GR|G)\b/);
  if (mPromo) {
    const u1 = (mPromo[2] || mPromo[4]) === 'GR' ? 'G' : (mPromo[2] || mPromo[4]);
    const u2 = mPromo[4] === 'GR' ? 'G' : mPromo[4];
    return `${mPromo[1].replace('.', ',')}${u1}+${mPromo[3].replace('.', ',')}${u2}`;
  }
  const mSimple = s.match(/\b(\d+(?:[.,]\d+)?)\s*(KG|GR|G|ML|LT|L)\b/);
  if (mSimple) {
    const unit = mSimple[2] === 'GR' ? 'G' : mSimple[2];
    return `${mSimple[1].replace('.', ',')}${unit}`;
  }
  return '';
}

const ERP_STOPWORDS = new Set([
  'RACAO', 'RACOES', 'SECA', 'UMIDA', 'UMIDO', 'ALIMENTO', 'COMPLETO', 'PARA',
  'DE', 'DA', 'DO', 'DAS', 'DOS', 'E', 'EM', 'COM', 'AO', 'A', 'O', 'SABOR',
  'EMBALAGEM', 'PACOTE', 'FARDO', 'FARDOS', 'FD', 'CAIXA', 'CAIXAS', 'CX', 'DISPLAY', 'DSP',
  'PORTE', 'PORTES', 'RACAS', 'RACA', 'CORE', 'MICRBM', 'MICROBIOMA', 'EQUILIBRADO', 'EQL',
  'DEFENSE', 'PLUS', 'FORMULA', 'ESPECIAL', 'PREMIUM', 'SUPER',
]);

const ERP_COMPACT_MAP = [
  [/\bMINIS?\s+E?\s*PEQUENOS?\b/g, 'MNPQ'],
  [/\bMEDIOS?\s+E?\s*GRANDES?\b/g, 'MDGD'],
  [/\bTODOS\s+OS\s+TAMANHOS\b/g, 'TDTM'],
  [/\bFILHOTES?\b/g, 'FILH'],
  [/\bADULTOS?\b/g, 'AD'],
  [/\bCASTRADOS?\b/g, 'CAST'],
  [/\bESTERILIZADOS?\b/g, 'CAST'],
  [/\bFRANGO\b/g, 'FRG'],
  [/\bCARNE\b/g, 'CAR'],
  [/\bSALMAO\b/g, 'SLM'],
  [/\bCORDEIRO\b/g, 'CORD'],
  [/\bARROZ\b/g, 'ARZ'],
  [/\bPEIXE\b/g, 'PEX'],
  [/\bSACHE\b/g, 'SCH'],
  [/\bCAES\b/g, 'CAO'],
  [/\bGATOS\b/g, 'GATO'],
];

/**
 * Gera um Nome Curto para ERP respeitando `maxChars` SEM NUNCA cortar o peso/fardo no final.
 * Preserva obrigatoriamente o sufixo de peso/embalagem (ex.: 5X2,5KG, 10,1KG, 15X85G)
 * e abrevia/encurta apenas o miolo (marca + linha + sabor/porte).
 */
export function formatErpShortName(sourceText, erpDesc = '', maxChars = DEFAULT_ERP_NAME_LIMIT) {
  const limit = Math.max(10, parseInt(maxChars, 10) || DEFAULT_ERP_NAME_LIMIT);
  const weightSuffix = extractErpWeightSuffix(erpDesc || sourceText);

  // Remove tokens de peso/fardo/caixa do miolo para não duplicar nem vazar FD/CX/5X3KG
  const stripWeights = (txt) =>
    asciiUpper(txt)
      .replace(/\b\d{1,3}\s*[X×]\s*\d+(?:[.,]\d+)?\s*(KG|GR|G|ML|LT|L)\b/g, ' ')
      .replace(/\b\d+(?:[.,]\d+)?\s*(KG|GR|G)?\s*\+\s*\d+(?:[.,]\d+)?\s*(KG|GR|G)\b/g, ' ')
      .replace(/\b\d+(?:[.,]\d+)?\s*(KG|GR|G|ML|LT|L)\b/g, ' ')
      .replace(/\b(FD|CX|FARDO|FARDOS|CAIXA|CAIXAS|DISPLAY|DSP)\b/g, ' ')
      .replace(/[()®™/&,+.-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  let core = stripWeights(sourceText || erpDesc);
  if (!core) core = stripWeights(erpDesc);

  const joinWithWeight = (c) => {
    const cleanCore = c.replace(/\s+/g, ' ').trim();
    if (!weightSuffix) return cleanCore.slice(0, limit).trim();
    if (!cleanCore) return weightSuffix.slice(0, limit);
    return `${cleanCore} ${weightSuffix}`;
  };

  // Se já couber direto (com palavras completas), retorna direto!
  let candidate = joinWithWeight(core);
  if (candidate.length <= limit) return candidate;

  // Passo 1: remover palavras de enchimento (RACAO, SECA, PARA, SABOR, etc.)
  const tokens1 = core.split(' ').filter((t) => t && !ERP_STOPWORDS.has(t));
  core = tokens1.join(' ');
  candidate = joinWithWeight(core);
  if (candidate.length <= limit) return candidate;

  // Passo 2: aplicar abreviações padrão pet no miolo
  for (const [re, repl] of ERP_COMPACT_MAP) {
    core = core.replace(re, repl);
    candidate = joinWithWeight(core);
    if (candidate.length <= limit) return candidate;
  }

  // Passo 3: encaixar o máximo de tokens inteiros no orçamento restante (sem cortar o sufixo de peso!)
  const budget = weightSuffix ? Math.max(4, limit - weightSuffix.length - 1) : limit;
  const words = core.split(' ').filter(Boolean);
  const picked = [];
  for (const w of words) {
    const next = picked.length ? `${picked.join(' ')} ${w}` : w;
    if (next.length <= budget) {
      picked.push(w);
    }
  }
  const finalCore = picked.length ? picked.join(' ') : core.slice(0, budget).trim();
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
  return titleCasePt(stripPackFromTitle(expandCommonAbbreviations(erpDesc)));
}

/**
 * Monta uma descrição linear corrida (1 único parágrafo, sem bullets, sem "Categoria: ...")
 * sempre no PESO UNITÁRIO (nunca menciona fardo, caixa, embalagem coletiva ou peso total).
 */
export function buildLinearDescription(ecommerceName, manufacturer, erpDesc, grounding = null) {
  const w = parseWeightInfo(erpDesc);
  const cleanName = stripPackFromTitle(ecommerceName);
  const parts = [];

  if (cleanName) {
    const unitFormatted = w.unitLabel ? w.unitLabel.replace(/(kg|g)$/i, ' $1') : '';
    const isSache = /\b(sache|sachê)\b/i.test(`${cleanName} ${erpDesc}`);
    const containerWord = isSache ? 'sachê' : 'embalagem';
    const weightPhrase = w.hasWeight && unitFormatted ? `em ${containerWord} de ${unitFormatted}` : '';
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
    'Nome Curto ERP',
    'Chars ERP',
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
