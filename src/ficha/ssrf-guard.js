// Validação estrita anti-SSRF para proxy de imagens e páginas de produto
// (compartilhada entre Front-end, Testes Unitários e Supabase Edge Function)

import { selectBestFrontImage, isPlaceholderUrl } from '../core/image-fetcher.js';

export const ALLOWED_DOMAIN_FAMILIES = Object.freeze([
  'cobasi.com.br',
  'petz.com.br',
  'petlove.com.br',
  'americanpet.com.br',
  'atacadao.com.br',
  'drhato.com.br',
  'polipet.com.br',
  'agrosolo.com.br',
  'savegnago.com.br',
  'bistek.com.br',
  'casadoprodutor.com.br',
  'metaonline.com.br',
  'nutri.vet.br',
  'granplus.com.br',
  'biofreshpet.com.br',
  'purina.com.br',
  'jauserve.com.br',
  'quatreepet.com.br',
  'farmaciaindiana.com.br',
  'dogsday.com.br',
  'shopcao.com.br',
  'empirepet.com.br',
  'lupipet.com.br',
  'mercadolivre.com.br',
  'petcaesecia.com.br',
  'petcenterexpress.com.br',
  'yespetstore.com.br',
  'ipirangamg.com.br',
]);

export const ALLOWED_EXACT_HOSTS = Object.freeze([
  ...ALLOWED_DOMAIN_FAMILIES,
  'cdn-cosmos.bluesoft.com.br',
  'images.openfoodfacts.org',
  'images.openpetfoodfacts.org',
  'http2.mlstatic.com',
  'cdn.shopify.com',
  'cdn.awsli.com.br',
  'images.tcdn.com.br',
]);

export const ALLOWED_SUFFIX_HOSTS = Object.freeze([
  '.vtexassets.com',
  '.vteximg.com.br',
  '.mlstatic.com',
  '.tcdn.com.br',
  '.mitiendanube.com',
  '.fbitsstatic.net',
  '.magazord.com.br',
  '.ecshop.com.br',
  '.awsli.com.br',
  ...ALLOWED_DOMAIN_FAMILIES.map((d) => `.${d}`),
]);

const PRIVATE_OR_LOCAL_RE =
  /^(?:localhost|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|\[?fe80:.*|\[?f[cd][0-9a-f]{2}:.*|.*\.local|.*\.internal)$/i;

const RAW_IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

/**
 * Valida se uma URL de imagem ou página de produto é segura para acesso server-side (anti-SSRF):
 * - Apenas HTTPS
 * - Sem credenciais embutidas (user:pass@)
 * - Bloqueia IPs privados/loopback/metadata/IPv4/IPv6 literais
 * - Exige domínio na allowlist oficial de varejo/fabricantes pet e CDNs autorizadas
 *
 * Retorna { ok: boolean, url?: string, host?: string, reason?: string }.
 */
export function validateProxyImageUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    return { ok: false, reason: 'URL inválida.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Apenas URLs https:// são permitidas.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URLs com credenciais embutidas não são permitidas.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || PRIVATE_OR_LOCAL_RE.test(host) || RAW_IPV4_RE.test(host) || host.includes(':')) {
    return { ok: false, reason: 'Host privado, loopback ou IP direto bloqueado (anti-SSRF).' };
  }

  const isExact = ALLOWED_EXACT_HOSTS.includes(host);
  const isSuffix = ALLOWED_SUFFIX_HOSTS.some((s) => host.endsWith(s) && host.length > s.length);
  if (!isExact && !isSuffix) {
    return { ok: false, reason: `Domínio não autorizado na allowlist: ${host}` };
  }

  return { ok: true, url: parsed.href, host };
}

function decodeHtmlAttr(val) {
  return String(val || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x2F;/gi, '/')
    .trim();
}

function normalizeRetailImageUrl(rawUrl, baseUrl = '') {
  const cleaned = decodeHtmlAttr(rawUrl);
  if (!cleaned || cleaned.startsWith('data:')) return '';
  let resolved;
  try {
    resolved = baseUrl ? new URL(cleaned, baseUrl) : new URL(cleaned);
  } catch {
    return '';
  }
  if (resolved.protocol === 'http:' && validateProxyImageUrl(resolved.href.replace(/^http:/i, 'https:')).ok) {
    resolved.protocol = 'https:';
  }
  if (resolved.protocol !== 'https:') return '';
  let href = resolved.href;
  // Normalizações de alta resolução para Petz e Petlove
  if (/images\.petz\.com\.br\/fotos\//i.test(href)) {
    href = href.replace(/_mini(?=\.[a-z]+(?:\?|$))/i, '');
  }
  if (/petlove\.com\.br\/images\/products\//i.test(href)) {
    href = href.replace('/small/', '/original/').replace('/medium/', '/original/');
  }
  if (isPlaceholderUrl(href)) return '';
  return href;
}

function collectJsonLdImages(node, baseUrl, gtin = '', outImages = [], outTitles = []) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdImages(item, baseUrl, gtin, outImages, outTitles);
    return;
  }
  if (Array.isArray(node['@graph'])) {
    collectJsonLdImages(node['@graph'], baseUrl, gtin, outImages, outTitles);
  }

  const rawType = node['@type'];
  const types = Array.isArray(rawType) ? rawType : rawType ? [rawType] : [];
  const isProductGroup = types.some((t) => /^ProductGroup$/i.test(String(t)));
  const isProduct = types.some((t) => /^Product$/i.test(String(t)));

  if (isProductGroup && Array.isArray(node.hasVariant)) {
    const exactVariants = gtin
      ? node.hasVariant.filter((v) => [v?.gtin13, v?.gtin, v?.gtin14, v?.gtin8, v?.sku].some((c) => String(c || '') === gtin))
      : [];
    const targetVariants = exactVariants.length > 0 ? exactVariants : node.hasVariant;
    for (const variant of targetVariants) {
      collectJsonLdImages(variant, baseUrl, gtin, outImages, outTitles);
    }
    if (typeof node.name === 'string' && node.name.trim()) outTitles.push(node.name.trim());
    return;
  }

  if (isProduct) {
    const code = String(node.gtin13 || node.gtin || node.gtin14 || node.gtin8 || '');
    if (gtin && code && code !== gtin) return;

    if (typeof node.name === 'string' && node.name.trim()) {
      outTitles.push(node.name.trim());
    }
    const pushImg = (entry) => {
      if (!entry) return;
      if (typeof entry === 'string') {
        const u = normalizeRetailImageUrl(entry, baseUrl);
        if (u) outImages.push(u);
      } else if (Array.isArray(entry)) {
        for (const sub of entry) pushImg(sub);
      } else if (typeof entry === 'object') {
        pushImg(entry.url || entry.contentUrl || entry.image);
      }
    };
    pushImg(node.image);
  }
}

function extractMetaContent(html, attrName, attrValues) {
  const results = [];
  const valPattern = attrValues.map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const tagRe = /<meta\s+[^>]*>/gi;
  const attrRe = new RegExp(`\\b${attrName}\\s*=\\s*["'](?:${valPattern})["']`, 'i');
  const contentRe = /\bcontent\s*=\s*["']([^"']+)["']/i;

  for (const [tag] of String(html || '').matchAll(tagRe)) {
    if (!attrRe.test(tag)) continue;
    const cm = tag.match(contentRe);
    if (cm?.[1]) results.push(cm[1]);
  }
  return results;
}

/**
 * Extrai a imagem principal e o título de um HTML de página de produto via:
 * 1. JSON-LD (`application/ld+json` -> `Product.image` / `ProductGroup.hasVariant`)
 * 2. OpenGraph (`<meta property="og:image:secure_url">` / `<meta property="og:image">`)
 * 3. Twitter Card (`<meta name="twitter:image">` / `<meta name="twitter:image:src">`)
 *
 * Filtra apenas URLs de imagem válidas e autorizadas pela allowlist anti-SSRF.
 */
export function extractProductImageFromHtml(html, baseUrl = '', { gtin = '', requireAllowlist = true, descHint = '' } = {}) {
  const source = String(html || '');
  if (!source) return { imageUrl: '', candidates: [], title: '' };

  const jsonLdImages = [];
  const titles = [];

  for (const [, rawJson] of source.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(rawJson.trim());
      collectJsonLdImages(parsed, baseUrl, gtin, jsonLdImages, titles);
    } catch {
      // Ignora blocos JSON-LD malformados
    }
  }

  const badAssetRe = /(?:^|[\/_.-])(?:logo|favicon|icon|sprite|banner|avatar|whatsapp|facebook|instagram)(?:[\/_.-]|$)|\.svg(?:\?|$)/i;

  const metaImages = [
    ...extractMetaContent(source, 'property', ['og:image:secure_url', 'og:image', 'og:image:url']),
    ...extractMetaContent(source, 'name', ['og:image', 'twitter:image', 'twitter:image:src']),
  ]
    .map((u) => normalizeRetailImageUrl(u, baseUrl))
    .filter((u) => u && !/(?:^|[\/_.-])(?:logo|favicon)(?:[\/_.-]|$)/i.test(u));

  // Fallback <img> para sites de fabricantes sem JSON-LD/og:image (ex.: quatreepet.com.br)
  const hintTokens = String(descHint || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .match(/[a-z0-9]{4,}/g)
    ?.filter((t) => !['racao', 'gatos', 'caes', 'snacks', 'para', 'adultos'].includes(t)) || [];
  const scoredImgTags = [];
  for (const [, rawSrc] of source.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)) {
    const normalized = normalizeRetailImageUrl(rawSrc, baseUrl);
    if (!normalized) continue;
    const lower = normalized.toLowerCase();
    if (badAssetRe.test(lower)) continue;
    if (!/\.(?:jpe?g|png|webp)(?:\?|$)/i.test(lower)) continue;
    let score = 0;
    for (const tk of hintTokens) {
      if (lower.includes(tk)) score += 10;
    }
    if (/(?:produto|product|catalogo|pack|uploads|vtex)/i.test(lower)) score += 5;
    if (score >= 5) scoredImgTags.push({ url: normalized, score });
  }
  scoredImgTags.sort((a, b) => b.score - a.score);
  const imgTagCandidates = scoredImgTags.map((s) => s.url);

  if (!titles.length) {
    const ogTitle =
      extractMetaContent(source, 'property', ['og:title'])[0] ||
      extractMetaContent(source, 'name', ['twitter:title'])[0] ||
      source.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] ||
      '';
    if (ogTitle) titles.push(decodeHtmlAttr(ogTitle));
  }

  const rankedJsonLd = selectBestFrontImage(jsonLdImages, gtin);
  const rankedMeta = selectBestFrontImage(metaImages, gtin);

  const combined = [];
  const seen = new Set();
  for (const candidate of [...rankedJsonLd, ...rankedMeta, ...imgTagCandidates]) {
    if (seen.has(candidate)) continue;
    if (requireAllowlist && !validateProxyImageUrl(candidate).ok) continue;
    seen.add(candidate);
    combined.push(candidate);
  }

  return {
    imageUrl: combined[0] || '',
    candidates: combined,
    title: titles[0] || '',
  };
}

/**
 * Executa fetch server-side validando cada salto de redirect contra a allowlist anti-SSRF.
 */
export async function fetchWithValidatedRedirects(
  rawUrl,
  {
    fetchImpl = globalThis.fetch,
    maxRedirects = 4,
    timeoutMs = 9000,
    headers = {
      'User-Agent': 'Mozilla/5.0 (compatible; EditorImagensCatalog/1.0)',
      Accept: 'image/avif,image/webp,image/apng,image/*,text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
    },
  } = {}
) {
  const initial = validateProxyImageUrl(rawUrl);
  if (!initial.ok || !initial.url) {
    return { ok: false, status: 400, reason: initial.reason || 'URL bloqueada.' };
  }

  let currentUrl = initial.url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetchImpl(currentUrl, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        return { ok: false, status: 502, reason: 'Redirecionamento sem cabeçalho Location.' };
      }
      let nextHref;
      try {
        nextHref = new URL(location, currentUrl).href;
      } catch {
        return { ok: false, status: 400, reason: 'Destino de redirecionamento inválido.' };
      }
      const nextCheck = validateProxyImageUrl(nextHref);
      if (!nextCheck.ok || !nextCheck.url) {
        return {
          ok: false,
          status: 400,
          reason: `Redirecionamento bloqueado (anti-SSRF): ${nextCheck.reason}`,
        };
      }
      currentUrl = nextCheck.url;
      continue;
    }

    if (res.url && res.url !== currentUrl) {
      const finalCheck = validateProxyImageUrl(res.url);
      if (!finalCheck.ok) {
        return {
          ok: false,
          status: 400,
          reason: `Destino final bloqueado (anti-SSRF): ${finalCheck.reason}`,
        };
      }
      currentUrl = finalCheck.url;
    }

    return { ok: true, response: res, finalUrl: currentUrl };
  }

  return { ok: false, status: 502, reason: 'Limite de redirecionamentos excedido.' };
}
