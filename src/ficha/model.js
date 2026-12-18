// Modelo de domínio, importação em lote, geração determinística inicial e exportação CSV para ERP/E-commerce

import { cleanText } from '../core/rules.js';
import { suggestCategory } from './categories.js';
import { classifyWmsRule, parseWeightInfo } from './wms-rules.js';

export const DEFAULT_ERP_NAME_LIMIT = 30;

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

export function generateInitialFields(erpDescription, manufacturerHint = '', erpLimit = DEFAULT_ERP_NAME_LIMIT) {
  const raw = cleanText(erpDescription);
  const manufacturer = cleanText(manufacturerHint) || detectManufacturer(raw);
  const expanded = expandCommonAbbreviations(raw);
  const ecommerceName = titleCasePt(expanded);
  const category = suggestCategory(raw);
  const wms = classifyWmsRule(raw, manufacturer);
  const weight = parseWeightInfo(raw);

  // Nome Curto ERP: versão compacta respeitando o limite configurado
  const shortBase = raw.toUpperCase().replace(/\s+/g, ' ').trim();
  const erpShortName = shortBase.length > erpLimit ? shortBase.slice(0, erpLimit).trim() : shortBase;

  // Descrição linear inicial determinística (pronta para edição manual ou futuro enriquecimento na Fase 3)
  const parts = [];
  if (ecommerceName) parts.push(`${ecommerceName}${manufacturer ? ` (${manufacturer})` : ''}.`);
  if (weight.hasWeight) {
    parts.push(
      weight.isMultipack
        ? `Apresentação em embalagem coletiva com ${weight.packCount} unidades de ${weight.unitLabel} (peso total ${weight.totalLabel}).`
        : `Embalagem de ${weight.unitLabel}.`
    );
  }
  parts.push(`Categoria: ${category}.`);
  const linearDescription = parts.join(' ');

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
    sentToEditor: false,
    updatedAt: new Date().toISOString(),
  };
}

export function getItemOverallStatus(item, erpLimit = DEFAULT_ERP_NAME_LIMIT) {
  const overLimit = (item.erpShortName || '').length > erpLimit;
  const hasPhotoAlert = item.photoStatus === 'mismatch' || item.photoStatus === 'check' || item.photoStatus === 'not_found';
  if (overLimit || hasPhotoAlert) return 'alert';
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
