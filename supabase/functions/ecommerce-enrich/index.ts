import { CATALOG_STORES } from '../../../src/core/sku.js';
import {
  lookupProductData,
  skuImageEvidence,
  selectBestFrontImage,
  isPlaceholderUrl,
} from '../../../src/core/image-fetcher.js';
import { PET_CATEGORIES } from '../../../src/ficha/categories.js';
import { validateAiFields } from '../../../src/ficha/model.js';
import {
  isValidEan,
  expandErpForSearch,
  extractUnitWeights,
  buildVtexSearchQueries,
  selectVtexSku,
} from '../../../src/ficha/query-expander.js';
import {
  validateProxyImageUrl,
  extractProductImageFromHtml,
  fetchWithValidatedRedirects,
  MAX_HTML_BYTES,
  MAX_IMAGE_BYTES,
} from '../../../src/ficha/ssrf-guard.js';
import {
  retailSearchTerm,
  retailProductLinks,
  parseTonicaoProduct,
  parsePetzProduct,
  parsePetloveResults,
} from '../../../src/core/retail-sources.js';

// Supabase Edge Function: ecommerce-enrich
// Ações:
//  1. "enrich": enriquece lotes de até 10 SKUs via Gemini Structured Outputs com grounding real
//  2. "proxy-image": proxy de imagem ou extração og:image/JSON-LD de página de produto com validação estrita anti-SSRF
//  3. "lookup-sku": consulta VTEX por GTIN em lojas predefinidas
//  4. "search-photo": cascata em 4 níveis (VTEX 8 lojas -> OpenPetFoodFacts/Cosmos -> Serper opcional -> Gemini Search Grounding)

const ALLOWED_ORIGINS = [
  'https://raffaelpena.github.io',
  'http://localhost',
  'http://127.0.0.1',
];

const VTEX_CASCADE_STORES = [
  { name: 'Cobasi', base: 'https://www.cobasi.com.br' },
  { name: 'American Pet', base: 'https://www.americanpet.com.br' },
  { name: 'Atacadão', base: 'https://www.atacadao.com.br' },
  { name: 'Dr. Hato', base: 'https://petshop.drhato.com.br' },
  { name: 'Polipet', base: 'https://www.polipet.com.br' },
  { name: 'Agrosolo', base: 'https://www.agrosolo.com.br' },
  { name: 'Farmácia Indiana', base: 'https://www.farmaciaindiana.com.br' },
  { name: "Dog's Day", base: 'https://www.dogsday.com.br' },
  { name: 'Savegnago', base: 'https://www.savegnago.com.br' },
  { name: 'Bistek', base: 'https://www.bistek.com.br' },
];

const VTEX_PRIORITY_GROUPS = [
  [VTEX_CASCADE_STORES[0]],
  [VTEX_CASCADE_STORES[1], VTEX_CASCADE_STORES[2]],
  [VTEX_CASCADE_STORES[3], VTEX_CASCADE_STORES[4], VTEX_CASCADE_STORES[5]],
  [VTEX_CASCADE_STORES[6], VTEX_CASCADE_STORES[7], VTEX_CASCADE_STORES[8], VTEX_CASCADE_STORES[9]],
];

const TRUSTED_SERPER_DOMAINS = [
  'petlove.com.br',
  'petz.com.br',
  'cobasi.com.br',
  'americanpet.com.br',
  'atacadao.com.br',
  'drhato.com.br',
  'polipet.com.br',
  'agrosolo.com.br',
  'mercadolivre.com.br',
  'petcaesecia.com.br',
  'lupipet.com.br',
  'petcenterexpress.com.br',
  'yespetstore.com.br',
  'ipirangamg.com.br',
  'granplus.com.br',
  'biofreshpet.com.br',
  'purina.com.br',
  'savegnago.com.br',
  'bistek.com.br',
  'casadoprodutor.com.br',
  'metaonline.com.br',
  'nutri.vet.br',
];

const HOST_LABELS: Record<string, string> = {
  'cobasi.com.br': 'Cobasi',
  'petz.com.br': 'Petz',
  'petlove.com.br': 'Petlove',
  'americanpet.com.br': 'American Pet',
  'atacadao.com.br': 'Atacadão',
  'drhato.com.br': 'Dr. Hato',
  'polipet.com.br': 'Polipet',
  'agrosolo.com.br': 'Agrosolo',
  'savegnago.com.br': 'Savegnago',
  'bistek.com.br': 'Bistek',
  'granplus.com.br': 'GranPlus',
  'biofreshpet.com.br': 'Biofresh',
  'purina.com.br': 'Purina',
  'casadoprodutor.com.br': 'Casa do Produtor',
  'metaonline.com.br': 'Meta Online',
  'nutri.vet.br': 'Nutri.Vet',
  'quatreepet.com.br': 'Quatree Oficial',
  'farmaciaindiana.com.br': 'Farmácia Indiana',
  'dogsday.com.br': "Dog's Day",
  'shopcao.com.br': 'Shop Cão',
  'empirepet.com.br': 'Empire Pet',
  'lupipet.com.br': 'Lupi Pet',
  'mercadolivre.com.br': 'Mercado Livre',
  'petcaesecia.com.br': 'Pet Cães e Cia',
  'petcenterexpress.com.br': 'Pet Center Express',
  'yespetstore.com.br': 'Yes Pet Store',
  'ipirangamg.com.br': 'Ipiranga Pet',
};

function resolveCorsOrigin(req: Request): string {
  const origin = req.headers.get('Origin') || '';
  if (ALLOWED_ORIGINS.some((allowed) => origin === allowed || origin.startsWith(allowed + ':'))) {
    return origin;
  }
  return 'https://raffaelpena.github.io';
}

function corsHeaders(req: Request, extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': resolveCorsOrigin(req),
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Expose-Headers': 'X-Resolved-Image-Url, X-Product-Title',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
    ...extra,
  };
}

function jsonResp(req: Request, status: number, body: unknown): Response {
  return Response.json(body, { status, headers: corsHeaders(req) });
}

function stripHtml(html: string): string {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6])>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .replace(/\.\s*\./g, '.')
    .trim();
}

function formatHostLabel(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    for (const [domain, label] of Object.entries(HOST_LABELS)) {
      if (host === domain || host.endsWith('.' + domain)) return label;
    }
    return host;
  } catch {
    return 'Web';
  }
}

function parseVtexDimensionsFromUrl(imageUrl: string): { width: number; height: number } {
  const m = String(imageUrl || '').match(/\/arquivos\/ids\/\d+-(\d{2,5})-(\d{2,5})\//i);
  if (m) {
    return { width: parseInt(m[1], 10) || 0, height: parseInt(m[2], 10) || 0 };
  }
  return { width: 0, height: 0 };
}

function buildVtexPageUrl(storeBase: string, product: any): string {
  const rawLink = typeof product?.link === 'string' ? product.link.trim() : '';
  if (rawLink.startsWith('https://') && validateProxyImageUrl(rawLink).ok) {
    return rawLink;
  }
  if (typeof product?.linkText === 'string' && /^[a-z0-9-]+$/i.test(product.linkText.trim())) {
    return `${storeBase}/${product.linkText.trim()}/p`;
  }
  return '';
}

function buildVtexGrounding(product: any, sku: any, title: string, sourceLabel: string) {
  const attributes: Record<string, string> = {};
  const specKeys = Array.isArray(product?.allSpecifications) ? product.allSpecifications : [];
  for (const key of specKeys) {
    const val = product?.[key];
    if (Array.isArray(val) && val.length > 0) {
      const joined = val.map((v: unknown) => stripHtml(String(v || ''))).filter(Boolean).join(', ');
      if (joined) attributes[key] = joined.slice(0, 300);
    }
  }
  const rawDesc = product?.description || product?.metaTagDescription || '';
  return {
    officialTitle: stripHtml(title),
    brand: stripHtml(product?.brand || ''),
    description: stripHtml(rawDesc).slice(0, 1800),
    attributes,
    source: sourceLabel,
  };
}

async function fetchVtexJson(url: string, timeoutMs = 5000): Promise<{ ok: boolean; unreachable?: boolean; data: any[] }> {
  try {
    const initialHost = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    let currentUrl = url;
    let res: Response | null = null;
    for (let hop = 0; hop < 2; hop++) {
      res = await fetch(currentUrl, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return { ok: false, unreachable: true, data: [] };
        const nextUrl = new URL(loc, currentUrl);
        const nextHost = nextUrl.hostname.toLowerCase().replace(/^www\./, '');
        if (nextUrl.protocol !== 'https:' || (nextHost !== initialHost && !nextHost.endsWith('.' + initialHost))) {
          return { ok: false, unreachable: true, data: [] };
        }
        currentUrl = nextUrl.href;
        continue;
      }
      break;
    }
    if (!res || !res.ok) {
      return { ok: false, unreachable: !res || res.status !== 404, data: [] };
    }
    const ct = res.headers.get('content-type') || '';
    if (/text\/html/i.test(ct)) {
      return { ok: false, unreachable: true, data: [] };
    }
    const parsed = await res.json();
    return { ok: true, data: Array.isArray(parsed) ? parsed : [] };
  } catch {
    return { ok: false, unreachable: true, data: [] };
  }
}

async function searchSingleVtexStore(
  store: { name: string; base: string },
  { cleanEan, erpDesc, unitWeight, vtexQueries, eanOnly = false, textOnly = false }: { cleanEan: string; erpDesc: string; unitWeight: string; vtexQueries: string[]; eanOnly?: boolean; textOnly?: boolean }
) {
  // 1. Primeiro por EAN exato (apenas se isValidEan for true)
  if (cleanEan && !textOnly) {
    const eanUrl = `${store.base}/api/catalog_system/pub/products/search?fq=alternateIds_Ean:${encodeURIComponent(cleanEan)}`;
    const eanRes = await fetchVtexJson(eanUrl, 5000);
    if (eanRes.ok && eanRes.data.length > 0) {
      const matched = selectVtexSku(eanRes.data, { gtin: cleanEan, erpDesc, unitWeight });
      if (matched) {
        const sourceLabel = matched.exactEan ? `${store.name} (EAN)` : `${store.name} (Busca expandida)`;
        const pageUrl = buildVtexPageUrl(store.base, matched.product);
        const evidence = skuImageEvidence(matched.product, matched.sku);
        const grounding = buildVtexGrounding(matched.product, matched.sku, matched.title, sourceLabel);
        const candidates = matched.images.map((imageUrl: string) => ({
          imageUrl,
          productTitle: grounding.officialTitle,
          source: sourceLabel,
          pageUrl,
          ...parseVtexDimensionsFromUrl(imageUrl),
          exact: matched.exactEan,
          skuTitleVerified: evidence.skuTitleVerified,
          sharedImages: evidence.sharedImages,
        }));
        return { candidates, grounding };
      }
    }
    if (eanRes.unreachable || eanOnly) {
      return null;
    }
  }
  if (eanOnly) return null;

  // 2. Depois por nome expandido (ft=<nome expandido>, com fallback de query curta)
  for (const queryText of vtexQueries) {
    if (!queryText || queryText.length < 3) continue;
    const ftUrl = `${store.base}/api/catalog_system/pub/products/search?ft=${encodeURIComponent(queryText)}`;
    const ftRes = await fetchVtexJson(ftUrl, 5000);
    if (ftRes.unreachable) return null;
    if (ftRes.ok && ftRes.data.length > 0) {
      const matched = selectVtexSku(ftRes.data, { gtin: cleanEan, erpDesc, unitWeight });
      if (matched) {
        const sourceLabel = matched.exactEan ? `${store.name} (EAN)` : `${store.name} (Busca expandida)`;
        const pageUrl = buildVtexPageUrl(store.base, matched.product);
        const evidence = skuImageEvidence(matched.product, matched.sku);
        const grounding = buildVtexGrounding(matched.product, matched.sku, matched.title, sourceLabel);
        const candidates = matched.images.map((imageUrl: string) => ({
          imageUrl,
          productTitle: grounding.officialTitle,
          source: sourceLabel,
          pageUrl,
          ...parseVtexDimensionsFromUrl(imageUrl),
          exact: matched.exactEan,
          skuTitleVerified: evidence.skuTitleVerified,
          sharedImages: evidence.sharedImages,
        }));
        return { candidates, grounding };
      }
    }
  }

  return null;
}

async function searchOpenFactsAndCosmosTier2(cleanEan: string, erpDesc: string, unitWeight: string, expandedQuery: string) {
  if (!cleanEan) return null;
  const weightSpec = extractUnitWeights(erpDesc, unitWeight);
  const endpoints = [
    { name: 'OpenPetFoodFacts', url: `https://world.openpetfoodfacts.org/api/v0/product/${encodeURIComponent(cleanEan)}.json` },
    { name: 'OpenFoodFacts', url: `https://world.openfoodfacts.org/api/v0/product/${encodeURIComponent(cleanEan)}.json` },
  ];

  let discoveredGrounding: any = null;

  for (const ep of endpoints) {
    try {
      const res = await fetch(ep.url, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) continue;
      const data = await res.json();
      if (!data || data.status !== 1 || !data.product) continue;
      const p = data.product;
      if ([data.code, p.code].some((c) => c && String(c) !== cleanEan)) continue;

      const rawTitle = stripHtml(p.product_name_pt || p.product_name || '');
      const fullTitle = [p.brands, rawTitle, p.quantity].filter(Boolean).join(' ').trim();

      if (weightSpec.hasMeasure && fullTitle) {
        const titleWeights = extractUnitWeights(fullTitle);
        if (titleWeights.hasMeasure) {
          if (titleWeights.kind !== weightSpec.kind) continue;
          const compatible = titleWeights.acceptedAmounts.some((a: number) =>
            weightSpec.acceptedAmounts.some((b: number) => Math.abs(a - b) <= Math.max(20, Math.round(Math.max(a, b) * 0.02)))
          );
          if (!compatible) continue;
        }
      }

      const grounding = {
        officialTitle: rawTitle || fullTitle,
        brand: stripHtml(p.brands || ''),
        description: stripHtml(p.generic_name_pt || p.ingredients_text_pt || p.ingredients_text || '').slice(0, 1200),
        attributes: {
          ...(p.quantity ? { Quantidade: stripHtml(p.quantity) } : {}),
        },
        source: ep.name,
      };
      if (!discoveredGrounding && (grounding.officialTitle || grounding.brand)) {
        discoveredGrounding = grounding;
      }

      const urls = selectBestFrontImage(
        [
          p.image_front_url,
          p.selected_images?.front?.display?.pt,
          p.selected_images?.front?.display?.en,
          p.image_url,
        ].filter((u) => typeof u === 'string' && u.length > 0),
        cleanEan
      ).filter((u: string) => !isPlaceholderUrl(u));

      if (urls.length > 0) {
        return {
          candidates: urls.map((imageUrl: string) => ({
            imageUrl,
            productTitle: fullTitle || expandedQuery || cleanEan,
            source: ep.name,
            pageUrl: '',
            width: 0,
            height: 0,
            exact: true,
            skuTitleVerified: Boolean(rawTitle),
            sharedImages: [],
          })),
          grounding,
        };
      }
    } catch {
      // Segue para próxima fonte
    }
  }

  // Fallback Cosmos Bluesoft com verificação anti-placeholder
  const cosmosUrl = `https://cdn-cosmos.bluesoft.com.br/products/${encodeURIComponent(cleanEan)}`;
  try {
    const hop = await fetchWithValidatedRedirects(cosmosUrl, { timeoutMs: 4500 });
    if (hop.ok && hop.response?.ok) {
      const ct = (hop.response.headers.get('content-type') || '').toLowerCase();
      if (ct.startsWith('image/') && !isPlaceholderUrl(hop.finalUrl || cosmosUrl)) {
        const bytes = await hop.response.arrayBuffer();
        if (bytes.byteLength >= 2500 && bytes.byteLength <= MAX_IMAGE_BYTES) {
          return {
            candidates: [
              {
                imageUrl: hop.finalUrl || cosmosUrl,
                productTitle: discoveredGrounding?.officialTitle || expandedQuery || cleanEan,
                source: 'Bluesoft Cosmos (EAN)',
                pageUrl: '',
                width: 0,
                height: 0,
                exact: false,
                skuTitleVerified: false,
                sharedImages: [],
              },
            ],
            grounding: discoveredGrounding,
          };
        }
      }
    }
  } catch {
    // Segue para Nível 3/4
  }

  return discoveredGrounding ? { candidates: [], grounding: discoveredGrounding } : null;
}

function isTitleWeightCompatible(candidateTitle: string, erpDesc: string, unitWeight: string): boolean {
  const expected = extractUnitWeights(erpDesc, unitWeight);
  if (!expected.hasMeasure) return true;
  const actual = extractUnitWeights(candidateTitle);
  if (!actual.hasMeasure) return true;
  if (actual.kind !== expected.kind) return false;
  return actual.acceptedAmounts.some((a: number) =>
    expected.acceptedAmounts.some((b: number) => Math.abs(a - b) <= Math.max(20, Math.round(Math.max(a, b) * 0.02)))
  );
}

async function searchSerperTier3(cleanEan: string, expandedQuery: string, erpDesc: string, unitWeight: string) {
  const serperKey = Deno.env.get('SERPER_API_KEY');
  if (!serperKey || (!expandedQuery && !cleanEan)) return null;

  const queriesToTry = cleanEan
    ? [`"${cleanEan}" ${expandedQuery}`.trim(), `${expandedQuery} embalagem`.trim()]
    : [`${expandedQuery} embalagem`.trim()];

  try {
    let images: any[] = [];
    for (const qText of queriesToTry) {
      if (!qText) continue;
      const res = await fetch('https://google.serper.dev/images', {
        method: 'POST',
        headers: {
          'X-API-KEY': serperKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          q: qText,
          gl: 'br',
          hl: 'pt-br',
          num: 8,
        }),
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (Array.isArray(data?.images) && data.images.length > 0) {
        images = data.images;
        break;
      }
    }
    if (images.length === 0) return null;
    const scored: { score: number; candidate: any }[] = [];

    for (const img of images) {
      const imageUrl = typeof img?.imageUrl === 'string' ? img.imageUrl.trim() : '';
      if (!imageUrl.startsWith('https://') || isPlaceholderUrl(imageUrl)) continue;
      const w = Number(img?.imageWidth) || 0;
      const h = Number(img?.imageHeight) || 0;
      if ((w > 0 && w < 300) || (h > 0 && h < 300)) continue;

      const title = stripHtml(img?.title || expandedQuery);
      if (!isTitleWeightCompatible(title, erpDesc, unitWeight)) continue;

      const link = typeof img?.link === 'string' && img.link.startsWith('https://') ? img.link.trim() : '';
      let domainHost = '';
      try {
        domainHost = new URL(link || imageUrl).hostname.toLowerCase().replace(/^www\./, '');
      } catch {
        continue;
      }

      const trustedIdx = TRUSTED_SERPER_DOMAINS.findIndex(
        (d) => domainHost === d || domainHost.endsWith('.' + d)
      );
      const allowlistedImg = validateProxyImageUrl(imageUrl).ok;
      const allowlistedPage = link ? validateProxyImageUrl(link).ok : false;

      let score = 0;
      if (trustedIdx !== -1) score += 100 - trustedIdx * 2;
      if (allowlistedImg) score += 40;
      if (allowlistedPage) score += 20;
      if (w >= 800 && h >= 800) score += 25;

      const label = formatHostLabel(link || imageUrl);
      scored.push({
        score,
        candidate: {
          imageUrl,
          productTitle: title,
          source: `${label} (Busca expandida)`,
          pageUrl: allowlistedPage ? link : '',
          width: w,
          height: h,
          exact: false,
          skuTitleVerified: false,
          sharedImages: [],
        },
      });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.length > 0 ? scored.map((s) => s.candidate) : null;
  } catch {
    return null;
  }
}

async function resolveGroundingRedirectUri(rawUri: string): Promise<string> {
  const uri = String(rawUri || '').trim();
  if (!uri.startsWith('https://')) return '';
  if (validateProxyImageUrl(uri).ok) return uri;
  if (!uri.startsWith('https://vertexaisearch.cloud.google.com/grounding-api-redirect/')) {
    return '';
  }
  try {
    const res = await fetch(uri, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(3000),
    });
    const loc = res.headers.get('location') || '';
    if (loc && validateProxyImageUrl(loc).ok) {
      return new URL(loc).href;
    }
  } catch {
    // Ignora redirect não resolvido
  }
  return '';
}

async function searchGeminiGroundingTier4(cleanEan: string, expandedQuery: string, erpDesc: string, unitWeight: string) {
  const apiKey = Deno.env.get('GEMINI_API_KEY');
  if (!apiKey || (!expandedQuery && !cleanEan)) return null;

  const configuredModel = Deno.env.get('GEMINI_MODEL') || 'gemini-3.5-flash-lite';
  const weightSpec = extractUnitWeights(erpDesc, unitWeight);
  const weightHint = weightSpec.acceptedWeights.length
    ? ` com peso/medida unitária exata de ${weightSpec.acceptedWeights.join(' ou ')}`
    : '';
  const prompt =
    `Localize a URL oficial da página deste produto${weightHint} em grandes pet shops ou fabricantes brasileiros ` +
    `(Petlove, Petz, Cobasi, Pet Cães e Cia, Mercado Livre, Lupi Pet, GranPlus, Biofresh, Purina, Atacadão, Dr. Hato, American Pet, Polipet, Agrosolo). ` +
    `Pesquise combinando ${cleanEan ? `"${cleanEan}" e ` : ''}${expandedQuery || erpDesc} para garantir o SKU e peso exatos. ` +
    `Liste as URLs https:// diretas das páginas do produto encontradas.`;

  // NUNCA enviar parâmetros descontinuados (temperature, top_p, top_k)
  const requestBody = JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    tools: [{ google_search: {} }],
  });

  const callGeminiSearch = async (modelName: string) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: requestBody,
      signal: AbortSignal.timeout(14000),
    });
  };

  try {
    let gRes = await callGeminiSearch(configuredModel);
    if (gRes.status === 404 && !Deno.env.get('GEMINI_MODEL') && configuredModel !== 'gemini-2.5-flash') {
      gRes = await callGeminiSearch('gemini-2.5-flash');
    }
    if (!gRes.ok) return null;

    const data = await gRes.json();
    const candidate0 = data?.candidates?.[0];
    const chunks = Array.isArray(candidate0?.groundingMetadata?.groundingChunks)
      ? candidate0.groundingMetadata.groundingChunks
      : [];
    const rawText = (candidate0?.content?.parts || [])
      .map((p: any) => String(p?.text || ''))
      .join('\n');

    const discoveredPages: { pageUrl: string; title: string }[] = [];
    const seenUrls = new Set<string>();

    for (const chunk of chunks) {
      const resolved = await resolveGroundingRedirectUri(chunk?.web?.uri || '');
      if (resolved && !seenUrls.has(resolved)) {
        seenUrls.add(resolved);
        discoveredPages.push({
          pageUrl: resolved,
          title: stripHtml(chunk?.web?.title || expandedQuery),
        });
      }
    }

    for (const match of rawText.matchAll(/https:\/\/[^\s"'<>)\]]+/gi)) {
      const cleanedUrl = match[0].replace(/[.,;]+$/, '');
      const check = validateProxyImageUrl(cleanedUrl);
      if (check.ok && check.url && !seenUrls.has(check.url)) {
        seenUrls.add(check.url);
        discoveredPages.push({
          pageUrl: check.url,
          title: expandedQuery,
        });
      }
    }

    if (discoveredPages.length === 0) return null;

    const imageCandidates: any[] = [];
    const pageOnlyFallbacks: any[] = [];

    for (const entry of discoveredPages.slice(0, 4)) {
      const hostLabel = formatHostLabel(entry.pageUrl);
      // Se a própria URL retornada já for uma imagem direta na allowlist
      if (/\.(?:jpe?g|png|webp|avif)(?:\?|$)/i.test(entry.pageUrl)) {
        imageCandidates.push({
          imageUrl: entry.pageUrl,
          productTitle: entry.title || expandedQuery,
          source: `${hostLabel} (Busca expandida)`,
          pageUrl: '',
          width: 0,
          height: 0,
          exact: false,
          skuTitleVerified: false,
          sharedImages: [],
        });
        continue;
      }

      try {
        const hop = await fetchWithValidatedRedirects(entry.pageUrl, { timeoutMs: 7000 });
        if (hop.ok && hop.response?.ok) {
          const ct = (hop.response.headers.get('content-type') || '').toLowerCase();
          if (ct.startsWith('image/')) {
            imageCandidates.push({
              imageUrl: hop.finalUrl || entry.pageUrl,
              productTitle: entry.title || expandedQuery,
              source: `${hostLabel} (Busca expandida)`,
              pageUrl: '',
              width: 0,
              height: 0,
              exact: false,
              skuTitleVerified: false,
              sharedImages: [],
            });
            continue;
          }
          if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
            const bytes = await hop.response.arrayBuffer();
            if (bytes.byteLength <= MAX_HTML_BYTES) {
              const html = new TextDecoder('utf-8').decode(bytes);
              const extracted = extractProductImageFromHtml(html, hop.finalUrl || entry.pageUrl, {
                gtin: cleanEan,
                requireAllowlist: true,
              });
              const resolvedTitle = extracted.title || entry.title || expandedQuery;
              if (extracted.imageUrl && isTitleWeightCompatible(resolvedTitle, erpDesc, unitWeight)) {
                imageCandidates.push({
                  imageUrl: extracted.imageUrl,
                  productTitle: resolvedTitle,
                  source: `${hostLabel} (Busca expandida)`,
                  pageUrl: hop.finalUrl || entry.pageUrl,
                  width: 0,
                  height: 0,
                  exact: false,
                  skuTitleVerified: false,
                  sharedImages: [],
                });
                continue;
              }
            }
          }
        }
      } catch {
        // Loja bloqueou fetch server-side (ex.: Cloudflare) -> devolve pageUrl validado como atalho clicável
      }

      pageOnlyFallbacks.push({
        imageUrl: '',
        productTitle: entry.title || expandedQuery,
        source: `${hostLabel} (Página encontrada)`,
        pageUrl: entry.pageUrl,
        width: 0,
        height: 0,
        exact: false,
        skuTitleVerified: false,
        sharedImages: [],
      });
    }

    return imageCandidates.length > 0 ? imageCandidates : pageOnlyFallbacks;
  } catch {
    return null;
  }
}

const SYSTEM_PROMPT = `Você é um especialista sênior em cadastro de produtos pet para e-commerce e cupom fiscal/PDV brasileiro.
Gere dados estruturados em JSON seguindo RIGOROSAMENTE estas regras:

Copie o codSig de cada linha exatamente como recebido. Ele identifica a linha da resposta e nunca deve aparecer nos textos do produto.
REGRAS OBRIGATÓRIAS:
1. PROIBIDO inventar dados técnicos (como % de proteína, ingredientes, sabores ou fases de vida) que não estejam no grounding fornecido ou na descrição ERP.
2. Se o grounding divergir da descrição ERP (ex.: Filhotes vs Adultos, 700g vs 1kg, Cão vs Gato), preencha "alerta_conflito" explicando objetivamente a divergência. Caso contrário, retorne "".
3. REGRA DE EMBALAGEM UNITÁRIA (CRÍTICA): O produto NUNCA deve ser cadastrado como fardo, caixa fechada ou display. Quando a descrição ERP vier com multiplicador (ex.: 5X3KG, 5X2,5KG, 10X1KG, 15X85G, 6X2KG), extraia e use SOMENTE o PESO UNITÁRIO (ex.: 3 kg / 3KG, 2,5 kg / 2,5KG, 1 kg / 1KG, 85 g / 85G) em TODOS os campos. Embalagens promocionais unitárias (ex.: 15KG+3KG) NÃO são fardo e devem ser mantidas normalmente (ex.: 15+3KG).
4. "nome_ecommerce": nome completo, claro e comercial em PT-BR com SOMENTE o peso unitário no final. NUNCA incluir "(Fardo ...)", "(Caixa ...)", "5x3 kg" ou qualquer menção a fardo/caixa/display.
5. "nome_fabricante": título oficial do produto no fabricante/marca com SOMENTE o peso unitário (ex.: "PURINA® ONE® ... 2,5 kg").
6. "nome_erp" (DESCRIÇÃO DE CUPOM UNIVERSAL — vale para rações, petiscos, areias, higiene, aves, roedores, peixes e acessórios):
   - CAIXA ALTA, SEM ACENTOS, respeitando estritamente o limite "erpMaxChars" de cada item (NUNCA ultrapassar nem cortar palavra pela metade).
   - Ordem obrigatória de prioridade:
     (1) Marca + Sublinha diferenciadora (ex.: ONE PLUS vs ONE CORE, PREMIER NATTU vs PREMIER FORM, GOLDEN SPEC vs GOLDEN FORM, SPECIAL DOG ULTRA, PIPICAT BIO, FUNNY BUNNY).
         - Remover palavras genéricas (RACAO, ALIMENTO, SECA, UMIDA, COMPLETO, PARA, COM, DE, SABOR).
         - Remover fabricante/marca-mãe APENAS quando redundante porque a submarca já identifica o produto (NESTLE; PURINA antes de ONE/CAT CHOW/DOG CHOW/FRISKIES/PRO PLAN/KANINA; KELCO antes de PIPICAT/KELCAT; ADIMAX antes de MAGNUS/FORMULA NATURAL; ALISUL/SUPRA antes de FUNNY BUNNY). Quando a marca for o nome principal (PREMIER, GOLDEN, SANOL, TIDY CATS), MANTÊ-LA.
     (2) Medida unitária no final (OBRIGATÓRIO, NUNCA truncar): 3KG, 2,5KG, 10,1KG, 85G, 500G, 500ML, 1L, 30UN, 15+3KG — sempre unitário, NUNCA 5X3KG, 15X85G, FD ou CX.
     (3) Diferenciador principal do SKU: espécie/público (GT, CAO, FILH, AD, CST, RP/PQ, RMG), tipo/função (URI, MILHO, SHAMP, TAPETE, SEMENTE, PAINCO, CHINCH).
     (4) Sabor / fragrância / cor abreviada quando couber (FRG, SLM, CRN, PX, CRD, ABOB, LT, PRT, VERM, VERD, NEUTRO).
7. "categoria": deve ser EXATAMENTE um dos valores do enum fornecido.
8. "descricao_linear": escreva 2 a 4 frases em um parágrafo, usando cerca de 45 a 85 palavras quando houver informações suficientes. Comece pelo tipo de produto, marca, variante e apresentação unitária. Depois explique os diferenciais confirmados com linguagem natural. Com poucos dados, escreva um texto menor em vez de preencher com benefícios genéricos. Para medicamentos, só cite espécies, indicações e composição quando confirmadas pela fonte pertinente. Nunca sugira dose nem afirme eficácia. UM ÚNICO parágrafo corrido (sem quebras de linha, sem bullets, sem escrever "Categoria: ..."), em português natural do Brasil (ex.: "ração úmida", nunca "húmida"), descrevendo a embalagem SEMPRE NO UNITÁRIO (ex.: "em pacote de 2,5 kg", "em embalagem de 3 kg", "em sachê de 85 g"). NUNCA escrever "em fardo", "em caixa", "embalagem coletiva" ou "peso total".

LT antes de um volume significa lata e PET antes de um volume indica garrafa PET. Descarte CX 6UN e similares. Preserve ml, nunca converta volume em massa. Conserve linha e variante no nome e no cupom. Nunca deduza espécie ou concentração. Com poucos dados, use duas frases factuais.

EXEMPLOS DE DESCRIÇÃO DE CUPOM (nome_erp) MULTI-CATEGORIA (20 vs 30 chars):
- ONE PLUS GATO TRAT URI CASTRADO FRG/SLM 5X3KG -> 20 chars: "ONE PLUS URI FRG 3KG" | 30 chars: "ONE PLUS GT URI FRG/SLM 3KG"
- ONE CORE MICRBM EQL CAO AD MNPQ FRG 5X2,5KG -> 20 chars: "ONE CORE FRG 2,5KG" | 30 chars: "ONE CORE CAO PQ FRG 2,5KG"
- PREMIER NATTU WILD CAO AD PQ ABOBORA 10,1KG -> 20 chars: "PREM NATTU PQ 10,1KG" | 30 chars: "PREMIER NATTU PQ ABOB 10,1KG"
- SPECIAL DOG ULTRALIFE AD RP CARNE 3X3KG -> 20 chars: "SPEC DOG ULT RP 3KG" | 30 chars: "SPEC DOG ULTRA AD RP CRN 3KG"
- PIPICAT BIO MILHO GRANULADO SANITARIO 4KG -> 20 chars: "PIPICAT BIO MIL 4KG" | 30 chars: "PIPICAT BIO MILHO 4KG"
- PASSARO FORTE PAINCO PRETO SC 5KG -> 20 chars: "P FORTE PAINCO P 5KG" | 30 chars: "PASSARO FORTE PAINCO PRT 5KG"
- FUNNY BUNNY CHINCHILA 700GR -> 20 chars: "FUNNY BUNNY CH 700G" | 30 chars: "FUNNY BUNNY CHINCHILA 700G"
- SANOL SHAMPOO ANTIPULGAS CAES 500ML -> 20 chars: "SANOL SH ANTIP 500ML" | 30 chars: "SANOL SHAMP ANTIPULGAS 500ML"

EXEMPLO COMPLETO DE SAÍDA:
Entrada: 7891000481028 | ONE CORE MICRBM EQL CAO AD MNPQ FRG 5X2,5KG (erpMaxChars=20)
- nome_ecommerce: "Ração Seca Purina ONE Microbioma Equilibrado para Cães Adultos Minis e Pequenos Sabor Frango 2,5 kg"
- nome_fabricante: "PURINA® ONE® Microbioma Equilibrado Cães Adultos Minis e Pequenos sabor Frango 2,5 kg"
- nome_erp: "ONE CORE FRG 2,5KG"
- categoria: "Cães > Rações > Ração Seca"
- descricao_linear: "Alimento seco Purina ONE Microbioma Equilibrado sabor frango, em embalagem de 2,5 kg. A versão é destinada a cães adultos de portes mini e pequeno."
- alerta_conflito: ""`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          codSig: { type: 'STRING' },
          nome_ecommerce: { type: 'STRING' },
          nome_fabricante: { type: 'STRING' },
          nome_erp: { type: 'STRING' },
          categoria: { type: 'STRING', enum: PET_CATEGORIES },
          descricao_linear: { type: 'STRING' },
          alerta_conflito: { type: 'STRING' },
        },
        required: [
          'codSig',
          'nome_ecommerce',
          'nome_fabricante',
          'nome_erp',
          'categoria',
          'descricao_linear',
          'alerta_conflito',
        ],
      },
    },
  },
  required: ['items'],
};

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method !== 'POST') {
    return jsonResp(request, 405, { error: 'Método inválido.' });
  }

  // Autenticação JWT obrigatória (mesmo padrão de platform-invite)
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return jsonResp(request, 401, { error: 'Entre na sua conta em Conta e equipe para usar este recurso.' });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  try {
    const authCheck = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey || '', Authorization: authorization },
      signal: AbortSignal.timeout(8000),
    });
    if (!authCheck.ok) {
      return jsonResp(request, 401, { error: 'Sessão inválida ou expirada. Entre novamente.' });
    }
  } catch {
    return jsonResp(request, 502, { error: 'Não foi possível validar sua sessão.' });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return jsonResp(request, 400, { error: 'Payload JSON inválido.' });
  }

  const action = body.action;

  // ============================================================
  // AÇÃO 4: SEARCH-PHOTO (CASCATA EM 4 NÍVEIS)
  // ============================================================
  if (action === 'search-photo') {
    const rawGtin = typeof body.gtin === 'string' ? body.gtin.trim() : '';
    const validEan = isValidEan(rawGtin);
    const cleanEan = validEan ? rawGtin : '';
    const erpDesc = typeof body.erpDesc === 'string' ? body.erpDesc.trim().slice(0, 240) : '';
    const unitWeight = typeof body.unitWeight === 'string' ? body.unitWeight.trim().slice(0, 40) : '';
    const rawPageUrls: string[] = [];
    if (Array.isArray(body.pageUrls)) {
      for (const u of body.pageUrls) {
        if (typeof u === 'string' && u.trim()) rawPageUrls.push(u.trim());
      }
    }
    if (typeof body.pageUrl === 'string' && body.pageUrl.trim()) {
      rawPageUrls.unshift(body.pageUrl.trim());
    }
    const hintPageUrls: string[] = [];
    for (const u of rawPageUrls) {
      const check = validateProxyImageUrl(u);
      if (check.ok && check.url && !hintPageUrls.includes(check.url)) {
        hintPageUrls.push(check.url);
      }
    }
    const expandedQuery = expandErpForSearch(erpDesc);
    const vtexQueries = buildVtexSearchQueries(erpDesc, unitWeight);

    if (!cleanEan && expandedQuery.length < 3 && hintPageUrls.length === 0) {
      return jsonResp(request, 400, { error: 'Informe um GTIN válido ou a descrição do produto.' });
    }

    const extractFromHintPages = async () => {
      const collected: any[] = [];
      for (const hintUrl of hintPageUrls.slice(0, 4)) {
        try {
          const hop = await fetchWithValidatedRedirects(hintUrl, { timeoutMs: 8000 });
          if (!hop.ok || !hop.response?.ok) continue;
          const ct = (hop.response.headers.get('content-type') || '').toLowerCase();
          const hostLabel = formatHostLabel(hop.finalUrl || hintUrl);
          if (ct.startsWith('image/')) {
            collected.push({
              imageUrl: hop.finalUrl || hintUrl,
              productTitle: expandedQuery || erpDesc,
              source: `${hostLabel} (Página)`,
              pageUrl: hintUrl,
              width: 0,
              height: 0,
              exact: false,
              skuTitleVerified: false,
              sharedImages: [],
            });
            continue;
          }
          if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
            const bytes = await hop.response.arrayBuffer();
            if (bytes.byteLength <= MAX_HTML_BYTES) {
              const html = new TextDecoder('utf-8').decode(bytes);
              const extracted = extractProductImageFromHtml(html, hop.finalUrl || hintUrl, {
                gtin: cleanEan,
                requireAllowlist: true,
                descHint: expandedQuery || erpDesc,
              });
              for (const imageUrl of extracted.candidates.slice(0, 3)) {
                collected.push({
                  imageUrl,
                  productTitle: extracted.title || expandedQuery || erpDesc,
                  source: `${hostLabel} (Página)`,
                  pageUrl: hop.finalUrl || hintUrl,
                  width: 0,
                  height: 0,
                  exact: false,
                  skuTitleVerified: false,
                  sharedImages: [],
                });
              }
            }
          }
        } catch {
          // Tenta próxima URL de referência
        }
      }
      return collected;
    };

    // Quando o usuário já colou URL(s) de referência na planilha:
    // 1) Tenta EAN exato nas lojas VTEX prioritárias (rápido e peso exato)
    // 2) Tenta imediatamente as URLs de referência coladas (evita estourar timeout rodando 10 lojas por texto antes)
    if (hintPageUrls.length > 0) {
      if (cleanEan) {
        for (const group of VTEX_PRIORITY_GROUPS.slice(0, 2)) {
          const results = await Promise.all(
            group.map((store) =>
              searchSingleVtexStore(store, { cleanEan, erpDesc, unitWeight, vtexQueries, eanOnly: true })
            )
          );
          const hit = results.find((r) => r && r.candidates.length > 0);
          if (hit) {
            return jsonResp(request, 200, {
              candidates: hit.candidates,
              grounding: hit.grounding,
              expandedQuery,
              validEan,
            });
          }
        }
      }
      const hintCandidates = await extractFromHintPages();
      if (hintCandidates.length > 0) {
        return jsonResp(request, 200, {
          candidates: hintCandidates,
          grounding: null,
          expandedQuery,
          validEan,
        });
      }
    }

    // Nível 1: Cascata VTEX multi-lojas com parada antecipada
    for (const group of VTEX_PRIORITY_GROUPS) {
      const results = await Promise.all(
        group.map((store) =>
          searchSingleVtexStore(store, { cleanEan, erpDesc, unitWeight, vtexQueries })
        )
      );
      const hit = results.find((r) => r && r.candidates.length > 0);
      if (hit) {
        return jsonResp(request, 200, {
          candidates: hit.candidates,
          grounding: hit.grounding,
          expandedQuery,
          validEan,
        });
      }
    }

    // Nível 2: Fallback OpenPetFoodFacts / OpenFoodFacts + Cosmos Bluesoft (apenas com EAN válido)
    let fallbackGrounding: any = null;
    if (cleanEan) {
      const tier2 = await searchOpenFactsAndCosmosTier2(cleanEan, erpDesc, unitWeight, expandedQuery);
      if (tier2?.grounding) fallbackGrounding = tier2.grounding;
      if (tier2 && tier2.candidates.length > 0) {
        return jsonResp(request, 200, {
          candidates: tier2.candidates,
          grounding: tier2.grounding || null,
          expandedQuery,
          validEan,
        });
      }
    }

    // Nível 3 (Opcional): Serper Images quando SERPER_API_KEY estiver configurada (prioriza "<EAN>" + nome expandido)
    const tier3Candidates = await searchSerperTier3(cleanEan, expandedQuery, erpDesc, unitWeight);
    if (tier3Candidates && tier3Candidates.length > 0) {
      return jsonResp(request, 200, {
        candidates: tier3Candidates,
        grounding: fallbackGrounding,
        expandedQuery,
        validEan,
      });
    }

    // Nível 4: Fallback gratuito com Gemini Search Grounding (sem temperature/top_p/top_k)
    const tier4Candidates = await searchGeminiGroundingTier4(cleanEan, expandedQuery, erpDesc, unitWeight);
    if (tier4Candidates && tier4Candidates.length > 0) {
      return jsonResp(request, 200, {
        candidates: tier4Candidates,
        grounding: fallbackGrounding,
        expandedQuery,
        validEan,
      });
    }

    return jsonResp(request, 200, {
      candidates: [],
      grounding: fallbackGrounding,
      expandedQuery,
      validEan,
    });
  }

  if (action === 'lookup-retail-photo') {
    const gtin = typeof body.gtin === 'string' && isValidEan(body.gtin) ? body.gtin.trim() : '';
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
    if (!title || title.length < 4) return jsonResp(request, 400, { error: 'Informe a descrição do produto.' });
    const readPage = async (url: string, latin1 = false) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(7000), redirect: 'error' });
      if (!response.ok || !/text\/html/i.test(response.headers.get('content-type') || '')) return '';
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > MAX_HTML_BYTES) return '';
      return new TextDecoder(latin1 ? 'windows-1252' : 'utf-8').decode(bytes);
    };
    const sources = [
      { kind: 'petlove', search: `https://www.petlove.com.br/busca?q=${encodeURIComponent(gtin || retailSearchTerm(title, 'petlove'))}` },
      { kind: 'tonicao', search: `https://www.tonicaopetshop.com.br/pesquisa.ecm?search_query=${encodeURIComponent(retailSearchTerm(title, 'tonicao'))}` },
      { kind: 'petz', search: `https://www.petz.com.br/busca?q=${encodeURIComponent(retailSearchTerm(title, 'petz'))}` },
    ];
    const findSource = async (source: { kind: string; search: string }) => {
      try {
        const listing = await readPage(source.search, source.kind === 'tonicao');
        if (source.kind === 'petlove') {
          const first = parsePetloveResults(listing, title, gtin);
          if (first.length || !gtin) return first;
          const byName = await readPage(`https://www.petlove.com.br/busca?q=${encodeURIComponent(retailSearchTerm(title, 'petlove'))}`);
          return parsePetloveResults(byName, title, gtin);
        }
        const links = retailProductLinks(listing, source.kind, title).slice(0, 3);
        const pages = await Promise.all(links.map((link: string) => readPage(link, source.kind === 'tonicao').catch(() => '')));
        return pages.flatMap((page: string) => source.kind === 'tonicao' ? parseTonicaoProduct(page, gtin) : parsePetzProduct(page, title, gtin));
      } catch { return []; }
    };
    const petlove = await findSource(sources[0]);
    if (petlove.some((row: any) => row.exact)) return jsonResp(request, 200, { candidates: petlove });
    const other = await Promise.all(sources.slice(1).map(findSource));
    return jsonResp(request, 200, { candidates: [...petlove, ...other.flat()].slice(0, 10) });
  }

  if (action === 'analyze-photo' || action === 'improve-photo') {
    const imageBase64 = body.imageBase64;
    const mimeType = body.mimeType;
    if (typeof imageBase64 !== 'string' || imageBase64.length < 100 || imageBase64.length > 5_400_000 ||
        !/^[A-Za-z0-9+/=]+$/.test(imageBase64) || !['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
      return jsonResp(request, 400, { error: 'Envie uma imagem válida de até 4 MB.' });
    }
    const apiKey = Deno.env.get('GEMINI_API_KEY');
    if (!apiKey) return jsonResp(request, 503, { error: 'GEMINI_API_KEY não configurada no Supabase.' });
    const improve = action === 'improve-photo';
    const model = improve ? (Deno.env.get('GEMINI_IMAGE_MODEL') || 'gemini-2.5-flash-image')
      : (Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash');
    const prompt = improve
      ? 'Melhore somente a qualidade técnica desta foto de produto: nitidez moderada, redução de ruído e fundo branco limpo. Preserve rigorosamente produto, formato da embalagem, cores, logotipo, texto, números, sabor, peso e variante. Não adicione nem remova objetos, texto ou selos. Se algum detalhe estiver ilegível, não o invente. Gere uma única imagem.'
      : 'Avalie esta foto de produto para catálogo. Responda APENAS JSON com as chaves quality ("boa", "conferir" ou "ruim"), issues (array de até 3 frases curtas em português brasileiro), readableLabel (boolean), recommendation (frase curta). Verifique nitidez, legibilidade do rótulo, cortes da embalagem, fundo e se a foto parece mostrar a unidade. Não afirme GTIN, sabor, peso ou variante se não forem legíveis. Não invente detalhes.';
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: imageBase64 } }] }],
          generationConfig: improve ? { responseModalities: ['TEXT', 'IMAGE'] } : { responseMimeType: 'application/json' } }),
        signal: AbortSignal.timeout(improve ? 80000 : 40000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return jsonResp(request, response.status === 429 ? 429 : 502, {
        error: response.status === 429 ? 'Limite do Gemini atingido. Tente mais tarde.' : 'Gemini indisponível para esta ação.',
      });
      const parts = data.candidates?.[0]?.content?.parts || [];
      if (improve) {
        const image = parts.map((part: any) => part.inlineData || part.inline_data).find((part: any) => part?.data && /^image\/(png|jpeg|webp)$/.test(part.mimeType || part.mime_type || ''));
        if (!image || image.data.length > 12_000_000) return jsonResp(request, 502, { error: 'O Gemini não retornou uma imagem utilizável.' });
        return jsonResp(request, 200, { imageBase64: image.data, mimeType: image.mimeType || image.mime_type, model });
      }
      const text = parts.map((part: any) => part.text || '').join('');
      const parsed = JSON.parse(text);
      const quality = ['boa', 'conferir', 'ruim'].includes(parsed.quality) ? parsed.quality : 'conferir';
      const issues = Array.isArray(parsed.issues) ? parsed.issues.slice(0, 3).map((x: unknown) => String(x).slice(0, 160)) : [];
      return jsonResp(request, 200, { quality, issues, readableLabel: parsed.readableLabel === true,
        recommendation: String(parsed.recommendation || '').slice(0, 200), model });
    } catch {
      return jsonResp(request, 502, { error: 'Falha ao analisar a foto com Gemini.' });
    }
  }

  if (action === 'search-web') {
    const gtin = typeof body.gtin === 'string' && isValidEan(body.gtin) ? body.gtin.trim() : '';
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 180) : '';
    if (!gtin && title.length < 3) return jsonResp(request, 400, { error: 'Informe o GTIN ou a descrição do produto.' });

    const key = Deno.env.get('BRAVE_SEARCH_API_KEY');
    if (!key) return jsonResp(request, 503, { error: 'A pesquisa web ainda não foi configurada no Supabase.' });

    const expandedTitle = expandErpForSearch(title) || title;
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.search = new URLSearchParams({
      q: [gtin && '"' + gtin + '"', expandedTitle].filter(Boolean).join(' '),
      count: '8', country: 'BR', search_lang: 'pt-br', safesearch: 'strict',
    }).toString();
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'X-Subscription-Token': key },
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 429) return jsonResp(request, 429, { error: 'Limite da pesquisa web atingido. Tente mais tarde.' });
      if (!response.ok) throw new Error('Consulta indisponível');
      const data = await response.json();
      const results = [];
      const seen = new Set<string>();
      for (const row of Array.isArray(data.web?.results) ? data.web.results : []) {
        if (typeof row.url !== 'string' || typeof row.title !== 'string') continue;
        let link;
        try { link = new URL(row.url); } catch { continue; }
        if (link.protocol !== 'https:' || link.username || link.password || seen.has(link.href)) continue;
        seen.add(link.href);
        results.push({ url: link.href, title: stripHtml(row.title).slice(0, 180) });
        if (results.length === 8) break;
      }
      return jsonResp(request, 200, { results });
    } catch {
      return jsonResp(request, 502, { error: 'O serviço de pesquisa web está indisponível.' });
    }
  }

  if (action === 'lookup-sku') {
    const { gtin, store } = body;
    if (typeof gtin !== 'string' || !isValidEan(gtin) ||
        !CATALOG_STORES.some((entry: { base: string }) => entry.base === store)) {
      return jsonResp(request, 400, { error: 'GTIN ou loja inválida.' });
    }
    try {
      const response = await fetch(store + '/api/catalog_system/pub/products/search?fq=alternateIds_Ean:' + gtin, {
        signal: AbortSignal.timeout(5500), redirect: 'error',
      });
      if (!response.ok) throw new Error();
      const products = await response.json();
      for (const product of products) {
        const sku = product.items?.find((row: { ean?: string; images?: unknown[] }) => row.ean === gtin);
        if (sku) {
          return jsonResp(request, 200, [{
            productName: product.productName, brand: product.brand,
            description: stripHtml(product.description || product.metaTagDescription || '').slice(0, 1800),
            items: [{ ean: gtin, name: sku.name, nameComplete: sku.nameComplete, images: sku.images, ...skuImageEvidence(product, sku) }],
          }]);
        }
      }
      return jsonResp(request, 200, []);
    } catch {
      return jsonResp(request, 502, { error: 'Catálogo indisponível.' });
    }
  }

  // ============================================================
  // AÇÃO 2: PROXY DE IMAGEM E EXTRAÇÃO DE PÁGINA DE PRODUTO (ANTI-SSRF)
  // ============================================================
  if (action === 'proxy-image') {
    const check = validateProxyImageUrl(body.url);
    if (!check.ok || !check.url) {
      return jsonResp(request, 400, { error: check.reason || 'URL bloqueada.' });
    }
    try {
      const hop = await fetchWithValidatedRedirects(check.url, { timeoutMs: 9000 });
      if (!hop.ok || !hop.response) {
        return jsonResp(request, hop.status || 400, { error: hop.reason || 'URL bloqueada.' });
      }
      const res = hop.response;
      if (!res.ok) {
        return jsonResp(request, 502, { error: `Origem retornou HTTP ${res.status}.` });
      }

      const ct = (res.headers.get('content-type') || '').toLowerCase();

      // Caso 1: URL direta de imagem (image/*)
      if (ct.startsWith('image/')) {
        const contentLen = parseInt(res.headers.get('content-length') || '0', 10);
        if (contentLen > MAX_IMAGE_BYTES) {
          return jsonResp(request, 413, { error: 'Imagem excede o limite de 10 MB.' });
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.byteLength > MAX_IMAGE_BYTES) {
          return jsonResp(request, 413, { error: 'Imagem excede o limite de 10 MB.' });
        }
        return new Response(bytes, {
          status: 200,
          headers: corsHeaders(request, {
            'Content-Type': ct,
            'X-Resolved-Image-Url': hop.finalUrl || check.url,
          }),
        });
      }

      // Caso 2: Página HTML de produto -> extrair og:image / twitter:image / JSON-LD Product.image
      if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
        const htmlLen = parseInt(res.headers.get('content-length') || '0', 10);
        if (htmlLen > MAX_HTML_BYTES) {
          return jsonResp(request, 413, { error: 'Página HTML excede o limite de 2 MB.' });
        }
        const htmlBytes = new Uint8Array(await res.arrayBuffer());
        if (htmlBytes.byteLength > MAX_HTML_BYTES) {
          return jsonResp(request, 413, { error: 'Página HTML excede o limite de 2 MB.' });
        }
        const encoding = /charset=(?:iso-8859-1|windows-1252|latin1)/i.test(ct) ? 'windows-1252' : 'utf-8';
        const html = new TextDecoder(encoding).decode(htmlBytes);
        const cleanGtin = typeof body.gtin === 'string' && isValidEan(body.gtin) ? body.gtin.trim() : '';
        const descHint = typeof body.descHint === 'string' ? body.descHint.trim().slice(0, 180) : '';
        const extracted = extractProductImageFromHtml(html, hop.finalUrl || check.url, {
          gtin: cleanGtin,
          requireAllowlist: true,
          descHint,
        });

        if (!extracted.candidates.length) {
          return jsonResp(request, 422, {
            error: 'Não foi encontrada imagem principal (og:image ou JSON-LD) autorizada nesta página de produto.',
          });
        }

        for (const candidateUrl of extracted.candidates.slice(0, 3)) {
          const imgHop = await fetchWithValidatedRedirects(candidateUrl, { timeoutMs: 9000 });
          if (!imgHop.ok || !imgHop.response?.ok) continue;
          const imgRes = imgHop.response;
          const imgCt = (imgRes.headers.get('content-type') || '').toLowerCase();
          if (!imgCt.startsWith('image/')) continue;
          const imgLen = parseInt(imgRes.headers.get('content-length') || '0', 10);
          if (imgLen > MAX_IMAGE_BYTES) {
            return jsonResp(request, 413, { error: 'Imagem excede o limite de 10 MB.' });
          }
          const imgBytes = new Uint8Array(await imgRes.arrayBuffer());
          if (imgBytes.byteLength > MAX_IMAGE_BYTES) {
            return jsonResp(request, 413, { error: 'Imagem excede o limite de 10 MB.' });
          }
          if (imgBytes.byteLength < 1000) continue;

          const extraHeaders: Record<string, string> = {
            'Content-Type': imgCt,
            'X-Resolved-Image-Url': imgHop.finalUrl || candidateUrl,
          };
          if (extracted.title) {
            extraHeaders['X-Product-Title'] = encodeURIComponent(extracted.title.slice(0, 200));
          }
          return new Response(imgBytes, {
            status: 200,
            headers: corsHeaders(request, extraHeaders),
          });
        }

        return jsonResp(request, 502, {
          error: 'Não foi possível baixar a imagem extraída da página do produto.',
        });
      }

      return jsonResp(request, 400, {
        error: `Content-Type inválido (esperado image/* ou text/html, recebido ${ct || 'vazio'}).`,
      });
    } catch {
      return jsonResp(request, 502, { error: 'Falha ao baixar imagem ou página da origem autorizada.' });
    }
  }

  // ============================================================
  // AÇÃO 1: ENRICH (GEMINI STRUCTURED OUTPUTS EM LOTES <= 10)
  // ============================================================
  if (action === 'enrich') {
    const apiKey = Deno.env.get('GEMINI_API_KEY');
    if (!apiKey) {
      return jsonResp(request, 503, { error: 'GEMINI_API_KEY não configurada no Supabase.' });
    }
    const model = Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash';
    const rawItems = Array.isArray(body.items) ? body.items.slice(0, 10) : [];
    if (rawItems.length === 0) {
      return jsonResp(request, 400, { error: 'Envie entre 1 e 10 itens em "items".' });
    }

    // Completa grounding server-side quando o cliente não enviou (apenas para EANs reais válidos)
    const prepared: { codSig: string; gtin: string; erpDesc: string; erpMaxChars: number; wmsRule: string; grounding: any }[] = [];
    for (const it of rawItems) {
      let grounding = it.grounding || null;
      const gtinStr = String(it.gtin || '').trim();
      if ((!grounding || !grounding.officialTitle) && isValidEan(gtinStr)) {
        const fetched = await lookupProductData(gtinStr, { expectedSku: String(it.erpDesc || '') });
        if (fetched) grounding = fetched;
      }
      prepared.push({
        codSig: String(it.codSig || ''),
        gtin: gtinStr,
        erpDesc: String(it.erpDesc || ''),
        erpMaxChars: Math.max(10, Math.min(80, Number(it.erpMaxChars) || 20)),
        wmsRule: String(it.wmsRule || ''),
        grounding,
      });
    }

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const payload = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: `Enriqueça os ${prepared.length} itens abaixo usando exclusivamente o grounding e a descrição ERP fornecidos:\n${JSON.stringify(prepared)}`,
            },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
      },
    };

    try {
      const gRes = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(45000),
      });
      if (!gRes.ok) {
        const errText = await gRes.text().catch(() => '');
        return jsonResp(request, 502, { error: `Erro na API Gemini (${gRes.status}): ${errText.slice(0, 200)}` });
      }

      const sanitizeUnitOnlyResponseItem = (item: Record<string, string>) => {
        const stripPackTitle = (s: string) =>
          String(s || '')
            .replace(/\s*\((?:fardo|caixa|display|pct|pacote\s+com)[^)]*\)/gi, '')
            .replace(/\b\d{1,3}\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(kg|gr|g|ml|lt|l)\b/gi, (_, val, unit) => {
              const u = unit.toLowerCase() === 'gr' ? 'g' : unit.toLowerCase();
              return `${val.replace('.', ',')} ${u}`;
            })
            .replace(/\s+/g, ' ')
            .trim();

        const cleanErp = (s: string) =>
          String(s || '')
            .replace(/\b\d{1,3}\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(kg|gr|g|ml|lt|l)\b/gi, (_, val, unit) => {
              const u = unit.toUpperCase() === 'GR' ? 'G' : unit.toUpperCase();
              return `${val.replace('.', ',')}${u}`;
            })
            .replace(/\b(?:FD|CX|FARDO|FARDOS|CAIXA|CAIXAS|DISPLAY|DSP)\b/gi, '')
            .replace(/\s+/g, ' ')
            .trim();

        const cleanDesc = (s: string) =>
          String(s || '')
            .replace(/em\s+(?:fardo|caixa|display|embalagem\s+coletiva)\s+com\s+\d+\s+(?:pacotes?|unidades?|sach[eê]s?|latas?)\s+de\s+(\d+(?:[.,]\d+)?\s*(?:kg|g|ml|l))(?:\s*\([^)]*total[^)]*\))?/gi, 'em embalagem de $1')
            .replace(/\s*\((?:peso\s+)?total\s+[^)]*\)/gi, '')
            .replace(/[\r\n]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        return {
          ...item,
          nome_ecommerce: stripPackTitle(item.nome_ecommerce),
          nome_fabricante: stripPackTitle(item.nome_fabricante),
          nome_erp: cleanErp(item.nome_erp),
          descricao_linear: cleanDesc(item.descricao_linear),
        };
      };

      const gJson = await gRes.json();
      const rawText = gJson?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const parsed = JSON.parse(rawText);
      const cleanedItems = Array.isArray(parsed?.items)
        ? parsed.items.flatMap((it: Record<string, string>) => {
            const input = prepared.find((row) => row.codSig === it.codSig);
            if (!input) return [];
            return [validateAiFields(sanitizeUnitOnlyResponseItem(it), input.erpDesc, input.erpMaxChars, input.grounding)];
          })
        : [];
      return jsonResp(request, 200, {
        model,
        items: cleanedItems,
      });
    } catch (err) {
      return jsonResp(request, 502, { error: `Falha ao processar resposta do Gemini: ${(err as Error)?.message || ''}` });
    }
  }

  return jsonResp(request, 400, { error: 'Ação inválida. Use "enrich", "search-photo" ou "proxy-image".' });
});
