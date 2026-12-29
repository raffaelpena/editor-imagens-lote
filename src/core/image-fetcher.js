import { hasStudioEdges, hasUniformDarkEdges } from './image-processor.js';
import { CATALOG_STORES, matchesSkuName, measures, conflictsWithSku, plausibleSkuName, packageType, isLogisticsPack, photoVariantConflict, expandPhotoQuery } from './sku.js';
// Browser-native product image search by EAN/GTIN or product name
// Features:
// - Smart front-packaging selection (avoids back/nutrition-facts photos like "-2.webp")
// - Visual + URL placeholder rejection (avoids "PRODUTO SEM IMAGEM" placeholders like Pet Camp)
// - CORS-safe multi-source cascade (Cobasi VTEX API, OpenPetFoodFacts, OpenFoodFacts, Cosmos via wsrv.nl)

import { cleanText, sanitizeFilenamePart } from './rules.js';
import { validGtin } from '../catalog/model.js';

export const PREFERRED_MIN_DIM = 800;
export const LOW_RES_THRESHOLD = 600;

export function isLowResolution(width, height, threshold = LOW_RES_THRESHOLD) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 || h <= 0) return false;
  return Math.max(w, h) < threshold;
}

export function photoQualityNotice(width, height, outputWidth = 0, outputHeight = 0) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 || h <= 0) return 'Resolução da foto não verificada';
  if (Math.max(w, h) < LOW_RES_THRESHOLD || Math.min(w, h) < 300) {
    return `Foto pequena (${w}×${h}px); a ampliação pode perder nitidez`;
  }
  const scale = Math.max((Number(outputWidth) || 0) / w, (Number(outputHeight) || 0) / h);
  if (scale > 1.5) return `Ampliação ${scale.toFixed(1)}×; confira nitidez e texto do rótulo`;
  return '';
}

const EAN_RE = /^\d{8,14}$/;

const PLACEHOLDER_URL_RE =
  /(?:sem[-_ ]?imagem|sem[-_ ]?foto|no[-_ ]?image|no[-_ ]?photo|placeholder|indisponivel|not[-_ ]?found|default[-_ ]?product|img[-_ ]?padrao)/i;

const FRONT_KEYWORDS_RE =
  /(?:frente|front|principal|main|capa|embalagem[-_ ]?frente)/i;

const BACK_OR_BAD_KEYWORDS_RE =
  /(?:verso|costas|back|traseira|tabela|nutricional|ingredientes|composicao|niveis|garantia|lateral|lado|detalhe|croquete|grao|ambientada|lifestyle|banner|selo|infografico)/i;

/**
 * Parses batch search input pasted from Excel or typed manually.
 * Supported formats per line:
 *   - "7891000481028"
 *   - "7891000481028\t130568-9"
 *   - "7891000481028\t130568-9\tONE CORE MICRBM EQL CAO AD MNPQ FRG 5X2,5KG"
 *   - "130568-9\t7891000481028\tONE CORE..." (auto-detects which column is the EAN!)
 *   - "Ração Purina One Gatos Castrados 1kg" (text-only search)
 */
export function parseSearchQueries(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const queries = [];

  for (const rawLine of lines) {
    const line = cleanText(rawLine);
    if (!line) continue;

    // Split by Tab, semicolon, pipe, or arrow
    let parts;
    if (line.includes('\t')) {
      parts = line.split('\t').map(cleanText).filter(Boolean);
    } else if (line.includes(';')) {
      parts = line.split(';').map(cleanText).filter(Boolean);
    } else if (line.includes('|')) {
      parts = line.split('|').map(cleanText).filter(Boolean);
    } else if (line.includes('->')) {
      parts = line.split('->').map(cleanText).filter(Boolean);
    } else {
      parts = [line];
    }

    // Skip obvious header rows
    if (
      parts.length >= 1 &&
      /^(gtin|ean|cod|codigo|código|sku|produto|status)$/i.test(parts[0])
    ) {
      continue;
    }

    if (parts.length === 1) {
      const token = parts[0];
      if (EAN_RE.test(token)) {
        queries.push({ raw: line, ean: token, targetName: '', productName: '' });
      } else {
        // Check if starts with an EAN followed by spaces + target/product
        const m = token.match(/^(\d{8,14})\s+(.+)$/);
        if (m) {
          const rest = cleanText(m[2]);
          const looksLikeCode = /^[A-Za-z0-9._-]{2,24}$/.test(rest) && !/\s/.test(rest);
          queries.push({
            raw: line,
            ean: m[1],
            targetName: looksLikeCode ? rest : '',
            productName: looksLikeCode ? '' : rest,
          });
        } else {
          queries.push({ raw: line, ean: '', targetName: '', productName: token });
        }
      }
      continue;
    }

    // Multi-column line: locate EAN column, target code column, and product name column
    const eanIdx = parts.findIndex((p) => EAN_RE.test(p));
    if (eanIdx !== -1) {
      const ean = parts[eanIdx];
      const others = parts.filter((_, i) => i !== eanIdx);
      let targetName = '';
      let productName = '';
      for (const o of others) {
        if (!targetName && /^[A-Za-z0-9._-]{2,28}$/.test(o) && !/\s/.test(o)) {
          targetName = o;
        } else {
          productName = productName ? `${productName} ${o}` : o;
        }
      }
      queries.push({ raw: line, ean, targetName, productName });
    } else {
      // No EAN: first token may be target code, rest is product name
      const firstIsCode = /^[A-Za-z0-9._-]{2,28}$/.test(parts[0]) && !/\s/.test(parts[0]);
      queries.push({
        raw: line,
        ean: '',
        targetName: firstIsCode ? parts[0] : '',
        productName: firstIsCode ? parts.slice(1).join(' ') : parts.join(' '),
      });
    }
  }

  return queries;
}

/**
 * Checks whether a URL looks like a "no image / placeholder" graphic.
 */
export function isPlaceholderUrl(url) {
  if (!url || typeof url !== 'string') return true;
  return PLACEHOLDER_URL_RE.test(url);
}

/**
 * Scores and sorts VTEX/catalog image entries so the FRONT of the packaging is always picked first.
 * Solves Example 5 (e.g. Cobasi listing "7891000481028-2.webp" [back] at index 0 and "7891000481028-1.webp" [front] at index 1).
 *
 * Accepts array of strings or VTEX image objects { imageUrl, imageLabel, imageText }.
 * Returns ordered array of clean image URLs.
 */
export function selectBestFrontImage(images, ean = '') {
  if (!Array.isArray(images) || images.length === 0) return [];

  const seen = new Set();
  const scored = [];

  images.forEach((entry, index) => {
    const url = typeof entry === 'string' ? entry : entry?.imageUrl || entry?.url || '';
    if (!/^https?:\/\//i.test(url) || seen.has(url) || isPlaceholderUrl(url)) return;
    seen.add(url);

    const label = typeof entry === 'object' ? String(entry?.imageLabel || '') : '';
    const text = typeof entry === 'object' ? String(entry?.imageText || '') : '';

    // Extract filename without query string
    const cleanPath = url.split('?')[0];
    const filename = cleanPath.slice(cleanPath.lastIndexOf('/') + 1);
    const filenameNoExt = filename.replace(/\.[a-z0-9]+$/i, '');

    let score = 0;

    // 1. Explicit front keywords in filename or label
    if (FRONT_KEYWORDS_RE.test(filename) || FRONT_KEYWORDS_RE.test(label)) {
      score += 120;
    }

    // 2. Explicit back / nutrition / detail keywords in filename or label
    if (BACK_OR_BAD_KEYWORDS_RE.test(filename) || BACK_OR_BAD_KEYWORDS_RE.test(label)) {
      score -= 130;
    }

    // 3. Numbered suffix in filename (e.g. "7891000481028-1.webp" vs "7891000481028-2.webp")
    const numMatch = filenameNoExt.match(/[-_](0?[1-9]\d?)$/);
    if (numMatch) {
      const n = parseInt(numMatch[1], 10);
      if (n === 1) {
        score += 100;
      } else if (n === 2) {
        score -= 70;
      } else if (n >= 3) {
        score -= 80 + Math.min(20, n);
      }
    }

    // 4. EAN match in filename (bonus when filename is "<EAN>-1" or "<EAN>")
    if (ean && filenameNoExt.includes(ean)) {
      score += 15;
    }

    // 5. VTEX label hints
    if (/^(1|main|principal|frente)$/i.test(label.trim())) {
      score += 40;
    }

    // 6. Mild penalty if text explicitly says verso/tabela
    if (BACK_OR_BAD_KEYWORDS_RE.test(text)) {
      score -= 40;
    }

    // Preserve original order as slight tie-breaker
    score -= index * 0.5;

    scored.push({ url, score, index });
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((s) => s.url);
}

/**
 * Inspects RGBA pixels of a decoded image to reject known "PRODUTO SEM IMAGEM" placeholders
 * (such as the Pet Camp orange/purple gray-pouch placeholder returned by Cosmos — Example 4)
 * and corrupt/blank images.
 *
 * Returns { isPlaceholder: boolean, reason: string | null }.
 */
export function isPlaceholderImage(rgba, width, height, url = '') {
  if (url && isPlaceholderUrl(url)) {
    return { isPlaceholder: true, reason: 'URL indica imagem placeholder' };
  }
  if (!rgba || width < 100 || height < 100) {
    return { isPlaceholder: true, reason: 'Imagem muito pequena ou inválida' };
  }

  const step = Math.max(1, Math.floor(Math.max(width, height) / 160));
  let totalSampled = 0;
  let nonWhite = 0;
  let orange = 0;
  let purple = 0;
  let neutralGray = 0;
  let colorful = 0;

  for (let y = 0; y < height; y += step) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x += step) {
      totalSampled++;
      const idx = rowOff + x * 4;
      const a = rgba[idx + 3];
      if (a <= 15) continue;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      if (r >= 242 && g >= 242 && b >= 242) continue;

      nonWhite++;
      if (r >= 200 && g >= 70 && g <= 155 && b <= 45) {
        orange++;
      } else if (r >= 25 && r <= 110 && g <= 55 && b >= 90 && b <= 195) {
        purple++;
      }

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC - minC;
      if (sat <= 16 && r >= 115) {
        neutralGray++;
      } else if (sat >= 35) {
        colorful++;
      }
    }
  }

  if (totalSampled === 0 || nonWhite / totalSampled < 0.015) {
    return { isPlaceholder: true, reason: 'Imagem praticamente em branco' };
  }

  const orangeRatio = orange / nonWhite;
  const purpleRatio = purple / nonWhite;
  const grayRatio = neutralGray / nonWhite;
  const colorfulRatio = colorful / nonWhite;

  // Signature 1: Pet Camp "PRODUTO SEM IMAGEM" placeholder (gray pouch + orange label + purple triangle)
  // Calibrated on real sample: orange ~21%, purple ~3%, gray ~70% (sum ~94%)
  if (
    orangeRatio >= 0.08 &&
    purpleRatio >= 0.01 &&
    grayRatio >= 0.45 &&
    orangeRatio + purpleRatio + grayRatio >= 0.8
  ) {
    return { isPlaceholder: true, reason: 'Placeholder "PRODUTO SEM IMAGEM" detectado (Pet Camp)' };
  }

  // Signature 2: Generic monochrome/gray "sem imagem" icon placeholder
  if (grayRatio >= 0.94 && colorfulRatio <= 0.015 && nonWhite / totalSampled >= 0.08) {
    return { isPlaceholder: true, reason: 'Placeholder monocromático sem foto detectado' };
  }

  return { isPlaceholder: false, reason: null };
}

/**
 * Detecta logos horizontais (ex.: logo Quatree / Shop Cão) e banners muito vazados
 * a partir da caixa delimitadora de pixels não-brancos.
 */
export function isLogoOrBannerImage(rgba, width, height) {
  if (!rgba || width < 40 || height < 40) return { isLogo: false, reason: null };
  const step = Math.max(1, Math.floor(Math.max(width, height) / 180));
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let nonWhiteCount = 0;

  for (let y = 0; y < height; y += step) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x += step) {
      const i = rowOff + x * 4;
      const a = rgba[i + 3];
      if (a <= 15) continue;
      if (rgba[i] < 245 || rgba[i + 1] < 245 || rgba[i + 2] < 245) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        nonWhiteCount++;
      }
    }
  }
  if (maxX < minX || maxY < minY || nonWhiteCount === 0) {
    return { isLogo: true, reason: 'Imagem sem conteúdo visível' };
  }
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const ar = bw / Math.max(1, bh);
  const sampledCols = Math.max(1, Math.floor((maxX - minX) / step) + 1);
  const sampledRows = Math.max(1, Math.floor((maxY - minY) / step) + 1);
  const boxFill = nonWhiteCount / (sampledCols * sampledRows);

  if (ar > 1.85 || (ar > 1.35 && boxFill < 0.58) || boxFill < 0.4) {
    return {
      isLogo: true,
      reason: `Logo ou banner horizontal detectado (proporção ${ar.toFixed(2)}, preenchimento ${Math.round(boxFill * 100)}%)`,
    };
  }

  // Detecta imagem dividida por faixa branca vertical (ex.: faixa promocional na esquerda + saco na direita)
  const colCounts = new Int32Array(sampledCols);
  let colIdx = 0;
  for (let x = minX; x <= maxX; x += step) {
    let hits = 0;
    for (let y = minY; y <= maxY; y += step) {
      const i = (y * width + x) * 4;
      if (rgba[i + 3] > 15 && (rgba[i] < 245 || rgba[i + 1] < 245 || rgba[i + 2] < 245)) {
        hits++;
      }
    }
    if (colIdx < sampledCols) colCounts[colIdx++] = hits;
  }
  const minActiveRows = Math.max(2, Math.round(sampledRows * 0.04));
  const minValleyCols = Math.max(2, Math.round(sampledCols * 0.035));
  const segments = [];
  let segStart = -1;
  let gap = 0;
  for (let c = 0; c < sampledCols; c++) {
    if (colCounts[c] >= minActiveRows) {
      if (segStart === -1) segStart = c;
      gap = 0;
    } else if (segStart !== -1) {
      gap++;
      if (gap >= minValleyCols) {
        segments.push({ start: segStart, end: c - gap });
        segStart = -1;
        gap = 0;
      }
    }
  }
  if (segStart !== -1) segments.push({ start: segStart, end: sampledCols - 1 });

  const majorSegments = segments.filter((seg) => {
    const segW = seg.end - seg.start + 1;
    if (segW < Math.max(3, Math.round(sampledCols * 0.12))) return false;
    let peak = 0;
    for (let c = seg.start; c <= seg.end; c++) {
      if (colCounts[c] > peak) peak = colCounts[c];
    }
    return peak >= sampledRows * 0.45;
  });
  if (majorSegments.length >= 2) {
    return {
      isLogo: true,
      reason: 'Imagem com faixa promocional / dois blocos separados por vale branco',
    };
  }

  return { isLogo: false, reason: null };
}

/**
 * Wraps an image URL in wsrv.nl CORS-friendly image proxy (always returns Access-Control-Allow-Origin: *).
 */
export function buildCorsImageUrl(url) {
  const clean = String(url || '').replace(/^https?:\/\//i, '');
  return `https://wsrv.nl/?url=${encodeURIComponent(clean)}&output=jpg&q=92`;
}

/**
 * Normalizes a string into lowercase ASCII tokens for fuzzy product-name matching.
 */
function tokenizeName(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/(\d)[.,](?=\d)/g, '$1d')
    .replace(/(\d)\s+(kg|ml|g|l)\b/g, '$1$2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

/**
 * Computes token overlap score between a user query name and a catalog product title.
 */
export function scoreProductNameMatch(queryName, candidateTitle) {
  const qTokens = tokenizeName(queryName);
  const cTokens = new Set(tokenizeName(candidateTitle));
  if (!qTokens.length || !cTokens.size) return 0;

  const requested = measures(queryName);
  if (requested.length && measures(candidateTitle).some(size => !requested.includes(size))) return 0;

  let hits = 0;
  for (const t of qTokens) {
    if (cTokens.has(t)) {
      hits += 1;
    } else {
      // Partial prefix match for abbreviated Excel names (e.g. "FRG" vs "FRANGO", "SLM" vs "SALMAO")
      for (const ct of cTokens) {
        if (ct.startsWith(t) && t.length >= 3) {
          hits += 0.6;
          break;
        }
      }
    }
  }
  return hits / qTokens.length;
}

/**
 * Fetches an image URL in the browser, falls back to wsrv.nl on CORS failure,
 * decodes pixels on an offscreen Canvas to run isPlaceholderImage(), and returns a validated Blob.
 */
export async function fetchAndValidateImage(url, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const skipPixelCheck = options.skipPixelCheck ?? (typeof document === 'undefined');

  if (isPlaceholderUrl(url)) {
    return { ok: false, reason: 'URL placeholder rejeitada' };
  }

  const urlsToTry = [url];
  if (!url.includes('wsrv.nl')) {
    urlsToTry.push(buildCorsImageUrl(url));
  }

  let blob = null;
  let finalUrl = url;

  for (const tryUrl of urlsToTry) {
    try {
      const res = await fetchImpl(tryUrl, { mode: 'cors', signal: AbortSignal.timeout(7000) });
      if (!res.ok) continue;
      const b = await res.blob();
      if (!b || b.size < 1500) continue;
      if (b.type && !b.type.startsWith('image/') && b.type !== 'application/octet-stream') continue;
      blob = b;
      finalUrl = tryUrl;
      break;
    } catch {
      // Try next URL (e.g. wsrv.nl fallback)
    }
  }

  if (!blob) {
    return { ok: false, reason: 'Não foi possível baixar a imagem' };
  }

  if (skipPixelCheck) {
    return { ok: true, blob, width: 0, height: 0, url: finalUrl, reason: null };
  }

  // Decode in browser to check dimensions and reject placeholders visually
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Falha ao decodificar imagem'));
      i.src = objectUrl;
    });

    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (natW < 100 || natH < 100) {
      return { ok: false, reason: `Resolução muito baixa (${natW}×${natH})` };
    }

    const maxDim = 256;
    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    // O filtro de placeholders exige ao menos 100 px nos dois eixos, inclusive em garrafas estreitas.
    const aw = Math.max(100, Math.round(natW * scale));
    const ah = Math.max(100, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = aw;
    canvas.height = ah;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, aw, ah);
    ctx.drawImage(img, 0, 0, aw, ah);
    const { data } = ctx.getImageData(0, 0, aw, ah);

    const check = isPlaceholderImage(data, aw, ah, url);
    if (check.isPlaceholder) {
      return { ok: false, reason: check.reason, rejectedPlaceholder: true };
    }

    if (options.rejectLogos) {
      const logoCheck = isLogoOrBannerImage(data, aw, ah);
      if (logoCheck.isLogo) {
        return { ok: false, qualityRejected: true, reason: logoCheck.reason };
      }
    }

    if (options.requireStudioEdges && !hasStudioEdges(data, aw, ah)) {
      return { ok: false, qualityRejected: true, reason: 'Fundo irregular nas bordas' };
    }
    return { ok: true, blob, width: natW, height: natH, url: finalUrl, reason: null, darkBackground: hasUniformDarkEdges(data, aw, ah) };
  } catch (err) {
    return { ok: false, reason: err?.message || 'Imagem inválida' };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function fetchJsonSafe(url, fetchImpl) {
  try {
    const res = await fetchImpl(url, { mode: 'cors', signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6])>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .replace(/\.\s*\./g, '.')
    .trim();
}

function skuTitle(prod, item) {
  return item?.nameComplete || [prod.productTitle || prod.productName, item?.name].filter(Boolean).join(' ');
}

function imageIdentity(url) {
  const path = String(url).split(/[?#]/)[0];
  return path.match(/\/arquivos\/ids\/(\d+)/i)?.[1] || path;
}

export function skuImageEvidence(product, sku) {
  const siblings = (product.items || []).filter(other => other !== sku);
  const shared = new Set(siblings.flatMap(other => selectBestFrontImage(other.images).map(imageIdentity)));
  const supportedTitle = sku.nameComplete || sku.name || (siblings.length === 0 ? skuTitle(product, sku) : '');
  return {
    skuTitleVerified: Boolean(supportedTitle) && sku.skuTitleVerified !== false,
    sharedImages: [...shared, ...(sku.sharedImages || [])],
  };
}

function extractVtexGrounding(prod, item) {
  const attributes = {};
  const specKeys = Array.isArray(prod?.allSpecifications) ? prod.allSpecifications : [];
  for (const key of specKeys) {
    const val = prod?.[key];
    if (Array.isArray(val) && val.length > 0) {
      const joined = val.map((v) => stripHtml(v)).filter(Boolean).join(', ');
      if (joined) attributes[key] = joined.slice(0, 300);
    }
  }
  const rawDesc = prod?.description || prod?.metaTagDescription || '';
  return {
    officialTitle: cleanText(skuTitle(prod, item)),
    brand: cleanText(prod?.brand || ''),
    description: stripHtml(rawDesc).slice(0, 1800),
    attributes,
  };
}

/**
 * Searches Cobasi VTEX public catalog API (CORS-enabled: Access-Control-Allow-Origin: *) by exact EAN.
 */
async function searchCobasiByEan(ean, fetchImpl, metadataOnly = false) {
  const data = await fetchJsonSafe(
    `https://www.cobasi.com.br/api/catalog_system/pub/products/search?fq=alternateIds_Ean:${encodeURIComponent(ean)}`,
    fetchImpl
  );
  if (!Array.isArray(data) || data.length === 0) return null;

  // Prefer the exact SKU matching EAN
  for (const prod of data) {
    for (const item of prod.items || []) {
      if (item.ean === ean && (metadataOnly || (Array.isArray(item.images) && item.images.length > 0))) {
        return {
          ...skuImageEvidence(prod, item),
          exact: true,
          source: 'Cobasi (EAN)',
          title: skuTitle(prod, item),
          candidates: selectBestFrontImage(item.images, ean),
          grounding: extractVtexGrounding(prod, item),
        };
      }
    }
  }
  return null;
}

/**
 * Searches Cobasi VTEX public catalog API by product name text.
 */
async function searchCobasiByText(productName, fetchImpl, ean, expectedSku = productName, multiple = false) {
  if (!productName || productName.trim().length < 3) return multiple ? [] : null;
  const data = await fetchJsonSafe(
    `https://www.cobasi.com.br/api/catalog_system/pub/products/search/${encodeURIComponent(productName.trim())}`,
    fetchImpl
  );
  if (!Array.isArray(data) || data.length === 0) return multiple ? [] : null;

  const matches = [];

  for (const prod of data) {
    for (const item of prod.items || []) {
      const title = skuTitle(prod, item);
      if (ean && item.ean && item.ean !== ean) continue;
      const exact = ean && item.ean === ean;
      const reference = [prod.brand, title].filter(Boolean).join(' ');
      if (!exact && !plausibleSkuName(expectedSku, reference)) continue;
      const full = matchesSkuName(expectedSku, reference);
      const score = exact ? 3 : full ? 2 : scoreProductNameMatch(expectedSku, title);
      if (score >= 0.65 && Array.isArray(item.images) && item.images.length) {
        matches.push({
          score,
          ...skuImageEvidence(prod, item),
          exact: Boolean(exact),
          source: exact ? 'Cobasi (EAN)' : 'Cobasi (Nome)',
          title,
          candidates: selectBestFrontImage(item.images, item.ean || ''),
          grounding: exact ? extractVtexGrounding(prod, item) : null,
        });
      }
    }
  }

  matches.sort((a, b) => b.score - a.score);
  return multiple ? matches : matches[0] || null;
}

/**
 * Searches OpenPetFoodFacts & OpenFoodFacts (both CORS-enabled: Access-Control-Allow-Origin: *).
 */
async function searchOpenFactsByEan(ean, fetchImpl, strict = false) {
  const endpoints = [
    { name: 'OpenPetFoodFacts', url: `https://world.openpetfoodfacts.org/api/v0/product/${encodeURIComponent(ean)}.json` },
    { name: 'OpenFoodFacts', url: `https://world.openfoodfacts.org/api/v0/product/${encodeURIComponent(ean)}.json` },
  ];

  let discoveredName = '';
  let discoveredGrounding = null;
  const photoResults = [];
  for (const ep of endpoints) {
    const data = await fetchJsonSafe(ep.url, fetchImpl);
    if (data && data.status === 1 && data.product) {
      const p = data.product;
      if ([data.code, p.code].some(code => code && String(code) !== ean)) continue;
      const exact = [data.code, p.code].some(code => String(code) === ean);
      if (strict && !exact) continue;
      const title = cleanText(p.product_name_pt || p.product_name || '');
      if (!discoveredName && title) {
        discoveredName = title;
      }
      const grounding = {
        officialTitle: title,
        source: ep.name,
        brand: cleanText(p.brands || ''),
        description: cleanText(p.generic_name_pt || p.ingredients_text_pt || p.ingredients_text || '').slice(0, 1200),
        attributes: {
          ...(p.quantity ? { Quantidade: cleanText(p.quantity) } : {}),
          ...(p.categories ? { Categorias: cleanText(p.categories).slice(0, 250) } : {}),
        },
      };
      if (!discoveredGrounding && (grounding.officialTitle || grounding.brand)) {
        discoveredGrounding = grounding;
      }
      const urls = [p.image_front_url, strict ? null : p.image_url, p.selected_images?.front?.display?.pt, p.selected_images?.front?.display?.en]
        .filter((u) => typeof u === 'string' && u.length > 0);
      const candidates = selectBestFrontImage(urls, ean);
      if (candidates.length > 0) {
        const result = { exact, skuTitleVerified: Boolean(title), source: ep.name,
          title: [p.brands, title, p.quantity].filter(Boolean).join(' '),
          candidates, discoveredName, grounding };
        if (!strict) return result;
        photoResults.push(result);
      }
    }
  }
  return { source: null, title: discoveredName, candidates: [], discoveredName, grounding: discoveredGrounding, photoResults };
}

/**
 * Secondary Brazilian VTEX supermarkets (Savegnago, Bistek) via CORS JSON wrapper fallback.
 * Runs only if primary CORS-native catalogs fail or return a placeholder (e.g. Example 4: 7891000332382).
 */
async function searchVtexStore(store, ean, fetchImpl, lookupCatalog, metadataOnly = false) {
  const targetUrl = `${store.base}/api/catalog_system/pub/products/search?fq=alternateIds_Ean:${encodeURIComponent(ean)}`;
  try {
    let data = await lookupCatalog?.(ean, store.base) ?? await fetchJsonSafe(targetUrl, fetchImpl);
    if (!Array.isArray(data) && !metadataOnly) {
      const envelope = await fetchJsonSafe(`https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`, fetchImpl);
      data = JSON.parse(envelope?.contents || '[]');
    }
    if (!Array.isArray(data)) return null;
    for (const prod of data) {
      for (const item of prod.items || []) {
        if (item.ean !== ean) continue;
        const candidates = selectBestFrontImage(item.images, ean);
        if (!metadataOnly && !candidates.length) continue;
        const grounding = extractVtexGrounding(prod, item);
        return {
          ...skuImageEvidence(prod, item),
          exact: true,
          source: store.name,
          title: grounding.officialTitle,
          candidates,
          grounding: { ...grounding, source: store.name },
        };
      }
    }
  } catch {
    // Outra fonte ainda pode ter o SKU.
  }
  return null;
}

export async function lookupProductData(ean, { fetchImpl = globalThis.fetch, lookupCatalog, expectedSku = '' } = {}) {
  if (!EAN_RE.test(ean)) return null;
  const [primary, facts, ...stores] = await Promise.all([
    searchCobasiByEan(ean, fetchImpl, true),
    searchOpenFactsByEan(ean, fetchImpl),
    ...CATALOG_STORES.map(store => searchVtexStore(store, ean, fetchImpl, lookupCatalog, true)),
  ]);
  const candidates = [
    primary && { ...primary.grounding, source: primary.source },
    facts.grounding,
    ...stores.map(result => result?.grounding),
  ].filter(data => {
    if (!data?.officialTitle) return false;
    const title = catalogReference(data);
    return !expectedSku || !conflictsWithSku(expectedSku, title) && matchesSkuName(expectedSku, title);
  });
  // Com o mesmo GTIN, prefira um registro que confirme a apresentação.
  const expectedPack = packageType(expectedSku);
  const primaryData = candidates.find(data => {
    const pack = packageType(data.officialTitle);
    return pack && (!expectedPack || pack === expectedPack);
  }) || candidates[0];
  if (!primaryData) return null;
  const primaryTitle = catalogReference(primaryData);
  const sources = candidates.filter(data => {
    if (data === primaryData) return false;
    const title = catalogReference(data);
    return !conflictsWithSku(primaryTitle, title) &&
      matchesSkuName(primaryTitle, title) && matchesSkuName(title, primaryTitle);
  });
  return { ...primaryData, sources: [primaryData.source, ...sources.map(data => data.source)].filter(Boolean) };
}

function catalogReference(data) {
  return [data.brand, data.officialTitle, data.attributes?.Quantidade].filter(Boolean).join(' ');
}

/**
 * Full multi-source search for a single product query ({ ean, targetName, productName }).
 * Guarantees:
 * - Always picks front packaging first (selectBestFrontImage)
 * - Always rejects "PRODUTO SEM IMAGEM" placeholders (isPlaceholderImage)
 * - Returns File-ready Blob + candidateUrls so user can switch angles in Preview modal
 */
export async function searchProductImage(query, options = {}) {
  const strict = Boolean(options.verifySku);
  const failures = new Set();
  const conflicts = new Set();
  const request = options.fetchImpl || globalThis.fetch;
  const fetchImpl = strict ? async (url, init) => {
    const host = new URL(url).hostname;
    try {
      const response = await request(url, init);
      if (!response.ok && ![404, 410].includes(response.status)) failures.add(host);
      if (response.ok && /catalog_system|\/api\/v0\/|api\.allorigins\.win/.test(url) &&
        /text\/html/i.test(response.headers.get('content-type') || '')) failures.add(host);
      return response;
    } catch (error) {
      failures.add(host);
      throw error;
    }
  } : request;
  const preferredMinDim = options.preferredMinDim ?? PREFERRED_MIN_DIM;
  const ean = cleanText(query.ean || '');
  const targetName = cleanText(query.targetName || '');
  const originalProductName = cleanText(query.productName || '');
  let productName = expandPhotoQuery(originalProductName);

  const rejectedPlaceholders = [];
  const rejectedQuality = new Set();
  const baseName = sanitizeFilenamePart(targetName || ean || productName || 'produto');
  let bestFallback = null;
  let capturedGrounding = null;

  const isHighRes = (hit) => {
    const maxDim = Math.max(hit.width || 0, hit.height || 0);
    // When skipPixelCheck is used in unit tests without dimensions, treat as accepted unless explicit dims provided
    return maxDim === 0 || maxDim >= preferredMinDim;
  };

  const considerFallback = (hit) => {
    if (bestFallback && hit.priority < bestFallback.priority) return;
    if (!bestFallback || hit.priority > bestFallback.priority) {
      bestFallback = hit;
      return;
    }
    const curArea = (bestFallback.width || 0) * (bestFallback.height || 0);
    const newArea = (hit.width || 0) * (hit.height || 0);
    if (newArea > curArea) {
      bestFallback = hit;
    }
  };

  const tryCandidates = async (candidates, source, matchedTitle, grounding = null, evidence = {}) => {
    const reference = [grounding?.brand, matchedTitle].filter(Boolean).join(' ');
    const expected = query.expectedSku;
    const variantConflict = photoVariantConflict(expected, reference);
    const mismatch = conflictsWithSku(expected, reference) || isLogisticsPack(matchedTitle);
    if (strict && (mismatch || variantConflict)) {
      conflicts.add(`${source}: ${matchedTitle} — ${variantConflict || 'medida ou embalagem divergente'}`);
      return null;
    }
    const priority = evidence.exact ? 3 : !expected ? 2 : conflictsWithSku(expected, reference) ? 0
      : matchesSkuName(expected, reference) ? 2 : 1;
    if (priority === 2 && grounding && !capturedGrounding) capturedGrounding = grounding;
    let localFallback = null;
    for (let i = 0; i < candidates.length; i++) {
      const asset = candidates[i];
      if (options.excludePhotoUrl && imageIdentity(asset) === imageIdentity(options.excludePhotoUrl)) continue;
      const assetName = String(asset).split(/[?#]/)[0].split('/').pop();
      const imageCodes = (assetName.match(/(?<!\d)\d{8,14}(?!\d)/g) || []).filter(validGtin);
      if (strict && ean && imageCodes.length && !imageCodes.includes(ean)) {
        conflicts.add(`${source}: arquivo identifica outro GTIN`);
        continue;
      }
      if (strict && (isLogisticsPack(assetName) || conflictsWithSku(expected || reference, assetName.replace(/[-_]/g, ' ').replace(/\.[^.]+$/, '')))) {
        conflicts.add(`${source}: arquivo indica medida ou embalagem divergente`);
        continue;
      }
      const linked = evidence.exact && evidence.skuTitleVerified &&
        !evidence.sharedImages?.includes(imageIdentity(asset));
      const complete = expected ? matchesSkuName(expected, reference) && measures(reference).length > 0 &&
        (!packageType(expected) || packageType(expected) === packageType(reference))
        : measures(reference).length > 0;
      const community = source === 'OpenPetFoodFacts' || source === 'OpenFoodFacts';
      const confirmed = Boolean(strict && linked && complete && !community);
      const reviewReason = !evidence.exact ? (source === 'Bluesoft Cosmos' ? 'O endereço da imagem contém o GTIN, mas falta vínculo verificável com o SKU' : 'Correspondência inferida pelo nome')
        : !linked ? 'Imagem genérica, compartilhada ou sem associação exclusiva com o SKU'
        : !complete ? 'Falta comprovar medida ou variante no título do SKU'
        : community ? 'Foto enviada por colaborador; confira se é imagem de estúdio da unidade' : '';
      const res = await fetchAndValidateImage(asset, strict ? { ...options, fetchImpl } : options);
      if (res.ok) {
        const ext = res.blob.type === 'image/png' ? '.png' : res.blob.type === 'image/webp' ? '.webp' : '.jpg';
        const hit = {
          found: true,
          priority: strict ? (confirmed ? 3 : evidence.exact ? 2 : 1) : priority,
          confirmed,
          darkBackground: res.darkBackground,
          reviewReason,
          failures,
          conflicts,
          blob: res.blob,
          fileName: `${baseName}${ext}`,
          width: res.width,
          height: res.height,
          lowResolution: isLowResolution(res.width, res.height),
          source,
          url: res.url,
          originalUrl: candidates[i],
          candidates: strict ? [asset] : candidates,
          candidateIndex: strict ? 0 : i,
          matchedTitle: matchedTitle || '',
          grounding: grounding || capturedGrounding,
          rejectedPlaceholders,
          reason: null,
        };
        if (strict) {
          considerFallback(hit);
          if (confirmed) return hit;
          continue;
        }
        if (isHighRes(hit)) {
          if (priority >= 2) return hit;
          considerFallback(hit);
          return null;
        }
        if (!localFallback || hit.width * hit.height > localFallback.width * localFallback.height) {
          localFallback = hit;
        }
      } else if (res.qualityRejected) {
        rejectedQuality.add(source);
      } else if (res.rejectedPlaceholder) {
        rejectedPlaceholders.push({ source, url: candidates[i], reason: res.reason });
      }
    }
    if (localFallback) considerFallback(localFallback);
    return null;
  };

  // 1. Cobasi by exact EAN (best quality 1500x1500 + multi-angle front selection)
  if (ean) {
    const cobasi = await searchCobasiByEan(ean, fetchImpl);
    if (cobasi?.candidates?.length) {
      const hit = await tryCandidates(cobasi.candidates, cobasi.source, cobasi.title, cobasi.grounding, cobasi);
      if (hit) return hit;
    }

    // 2. OpenPetFoodFacts & OpenFoodFacts by EAN
    const openFacts = await searchOpenFactsByEan(ean, fetchImpl, strict);
    if (openFacts.grounding && !capturedGrounding &&
        (!query.expectedSku || matchesSkuName(query.expectedSku, openFacts.title))) {
      capturedGrounding = openFacts.grounding;
    }
    if (openFacts.discoveredName && !productName) {
      productName = expandPhotoQuery(openFacts.discoveredName);
    }
    // 3. Prefer a catalog SKU with its own title over a bare CDN URL.
    if (options.enableSecondaryVtex !== false) {
      const stores = await Promise.all(CATALOG_STORES.map(store => searchVtexStore(store, ean, fetchImpl, options.lookupCatalog)));
      for (const secondary of stores.filter(Boolean)) {
        const hit = await tryCandidates(secondary.candidates, secondary.source, secondary.title, secondary.grounding, secondary);
        if (hit) return hit;
      }
    }
    if (options.lookupRetailPhotos && productName) {
      const retail = await options.lookupRetailPhotos(ean, productName);
      for (const candidate of retail || []) {
        if (!candidate?.candidates?.length) continue;
        const hit = await tryCandidates(candidate.candidates, candidate.source, candidate.title, candidate.grounding, candidate);
        if (hit) return hit;
      }
    }
    // Fotos comunitárias podem ser úteis para conferência, mas não confirmam
    // automaticamente que a imagem é uma foto de catálogo daquele SKU.
    for (const data of strict ? openFacts.photoResults : []) {
      if (!data.candidates.length) continue;
      const hit = await tryCandidates(data.candidates, data.source, data.title, data.grounding, data);
      if (hit) return hit;
    }
    // A evidência de GTIN exato prevalece sobre uma foto apenas inferida pelo nome.
    if (!strict && bestFallback?.priority === 3) return bestFallback;
    // 4. Bluesoft Cosmos CDN via wsrv.nl (strictly filtered by isPlaceholderImage; if low-res, saved as fallback while checking better sources)
    const cosmosUrl = buildCorsImageUrl(`https://cdn-cosmos.bluesoft.com.br/products/${encodeURIComponent(ean)}`);
    const cosmosHit = await tryCandidates([cosmosUrl], 'Bluesoft Cosmos', '', capturedGrounding);
    if (cosmosHit) return cosmosHit;
  }

  if (!ean && options.lookupRetailPhotos && productName) {
    const retail = await options.lookupRetailPhotos('', productName);
    for (const candidate of retail || []) {
      if (!candidate?.candidates?.length) continue;
      const hit = await tryCandidates(candidate.candidates, candidate.source, candidate.title, candidate.grounding, candidate);
      if (hit) return hit;
    }
  }

  // 5. Cobasi text search by product name quando o GTIN não deu foto vinculada.
  if (productName) {
    const compact = productName.match(/^(Guabi Natural) (.+?)(?: (\d+(?:[.,]\d+)? (?:kg|g|ml|l)))?$/i);
    const terms = new Set([productName]);
    if (strict && compact?.[3]) terms.add(`${compact[1]} ${compact[3]}`);
    if (originalProductName !== productName && !strict) terms.add(originalProductName);
    for (const term of terms) {
      const matches = await searchCobasiByText(term, fetchImpl, ean, expandPhotoQuery(query.expectedSku || productName), strict);
      for (const byText of strict ? matches : [matches]) {
        if (!byText?.candidates?.length) continue;
        const hit = await tryCandidates(byText.candidates, byText.source, byText.title, byText.grounding, byText);
        if (hit) return hit;
      }
    }
  }

  // 6. Accept the highest-resolution fallback found if no >= 800px image was available
  if (bestFallback) {
    return bestFallback;
  }

  return {
    found: false,
    blob: null,
    fileName: `${baseName}.jpg`,
    width: 0,
    height: 0,
    lowResolution: false,
    source: null,
    url: null,
    originalUrl: null,
    candidates: [],
    candidateIndex: -1,
    matchedTitle: productName || ean,
    grounding: capturedGrounding,
    rejectedPlaceholders,
    failures,
    conflicts,
    reason: rejectedPlaceholders.length
      ? `Apenas imagem placeholder encontrada (${rejectedPlaceholders[0].reason})`
      : rejectedQuality.size ? `Fotos descartadas por fundo irregular (${[...rejectedQuality].join(', ')})`
        : 'Produto não encontrado nos catálogos consultados',
  };
}
