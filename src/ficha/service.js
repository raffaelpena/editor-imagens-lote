import { expandPhotoQuery } from '../core/sku.js';
import { validateAiFields, savedProductData, productReference } from './model.js';
// Serviço de busca de fotos reais, conferência de peso/variante e preparo de arquivo <COD_SIG>.jpg para o Editor em Lote

import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../cloud/config.js';
import { sanitizeFilenamePart } from '../core/rules.js';
import {
  searchProductImage,
  lookupProductData,
  fetchAndValidateImage,
  isLowResolution,
  isPlaceholderImage,
  isLogoOrBannerImage,
} from '../core/image-fetcher.js';
import { hasStudioEdges, hasUniformDarkEdges, processImageToBytes } from '../core/image-processor.js';
import { buildZipBlob, readZipEntries, mergeZipEntries } from '../core/zip-builder.js';
import { checkPhotoCompatibility } from './wms-rules.js';
import { isValidEan, expandErpForSearch, extractUnitWeights } from './query-expander.js';
import { validateProxyImageUrl } from './ssrf-guard.js';

const HOST_DISPLAY_NAMES = Object.freeze({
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
  'farmaciaindiana.com.br': 'Farmácia Indiana',
  'dogsday.com.br': "Dog's Day",
  'quatreepet.com.br': 'Quatree Oficial',
  'shopcao.com.br': 'Shop Cão',
  'empirepet.com.br': 'Empire Pet',
  'lupipet.com.br': 'Lupi Pet',
  'mercadolivre.com.br': 'Mercado Livre',
  'petcaesecia.com.br': 'Pet Cães e Cia',
  'petcenterexpress.com.br': 'Pet Center Express',
  'yespetstore.com.br': 'Yes Pet Store',
  'ipirangamg.com.br': 'Ipiranga Pet',
  'granplus.com.br': 'GranPlus',
  'biofreshpet.com.br': 'Biofresh',
  'purina.com.br': 'Purina',
  'casadoprodutor.com.br': 'Casa do Produtor',
  'metaonline.com.br': 'Meta Online',
  'nutri.vet.br': 'Nutri.Vet',
});

function formatSourceHost(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    for (const [domain, label] of Object.entries(HOST_DISPLAY_NAMES)) {
      if (host === domain || host.endsWith('.' + domain)) return label;
    }
    return '';
  } catch {
    return '';
  }
}

function isLikelyHtmlPageUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname.toLowerCase();
    if (/\.(?:jpe?g|png|webp|gif|avif|bmp|svg)$/i.test(path)) return false;
    if (
      path.includes('/arquivos/ids/') ||
      path.includes('/images/products/') ||
      path.includes('/fotos/') ||
      parsed.hostname.includes('vteximg.com.br') ||
      parsed.hostname.includes('vtexassets.com') ||
      parsed.hostname === 'cdn-cosmos.bluesoft.com.br' ||
      parsed.hostname === 'http2.mlstatic.com' ||
      parsed.hostname.includes('openfoodfacts.org') ||
      parsed.hostname.includes('openpetfoodfacts.org') ||
      parsed.hostname === 'wsrv.nl'
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function inspectDecodedBlob(blob, sourceUrl = '', options = {}) {
  const skipPixelCheck = options.skipPixelCheck ?? (typeof document === 'undefined');
  if (skipPixelCheck) {
    return { ok: true, width: 0, height: 0, darkBackground: false };
  }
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
    const check = isPlaceholderImage(data, aw, ah, sourceUrl);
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
    return {
      ok: true,
      width: natW,
      height: natH,
      darkBackground: hasUniformDarkEdges(data, aw, ah),
    };
  } catch (err) {
    return { ok: false, reason: err?.message || 'Imagem inválida' };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Monta o nome de arquivo padrão para envio ao Editor em Lote: <COD_SIG>.jpg (ou <GTIN>.jpg se não houver COD SIG).
 */
export function buildTargetPhotoFilename(item, mime = 'image/jpeg') {
  const base = sanitizeFilenamePart(item.codSig || item.gtin || item.erpShortName || 'produto');
  const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
  return `${base}${ext}`;
}

/**
 * Monta uma URL de busca pronta no Google Imagens para fallback manual,
 * omitindo GTINs inválidos/internos e expandindo siglas do ERP.
 */
export function buildGoogleImagesUrl(item) {
  const gtin = isValidEan(item.gtin) ? `"${String(item.gtin).trim()}"` : '';
  const rawName = item.erpDescription || item.ecommerceName || '';
  const expanded = expandErpForSearch(rawName) || expandPhotoQuery(rawName);
  const parts = [gtin, expanded].filter(Boolean);
  return `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(parts.join(' '))}`;
}

function catalogLookup(options) {
  return async (gtin, store) => {
    if (!options.accessToken || !isValidEan(gtin)) return null;
    try {
      const response = await (options.fetchImpl || fetch)(SUPABASE_URL + '/functions/v1/ecommerce-enrich', {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: 'Bearer ' + options.accessToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'lookup-sku', gtin, store }),
        signal: AbortSignal.timeout(8000),
      });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  };
}

export async function findProductDataForItem(item, options = {}) {
  if (isValidEan(item.gtin)) {
    const byEan = await lookupProductData(String(item.gtin).trim(), {
      fetchImpl: options.fetchImpl,
      lookupCatalog: catalogLookup(options),
      expectedSku: item.erpDescription,
    });
    if (byEan) return byEan;
  }
  if (options.accessToken && item.erpDescription) {
    const cascade = await requestEdgePhotoCascade(item, options);
    if (cascade?.ok && cascade.data?.grounding?.officialTitle) {
      return cascade.data.grounding;
    }
  }
  return null;
}

export function lookupRetailPhotos(gtin, title, { accessToken, fetchImpl = globalThis.fetch } = {}) {
  if (!accessToken || !title) return Promise.resolve([]);
  const cleanGtin = isValidEan(gtin) ? String(gtin).trim() : '';
  return fetchImpl(`${SUPABASE_URL}/functions/v1/ecommerce-enrich`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'lookup-retail-photo', gtin: cleanGtin, title }),
    signal: AbortSignal.timeout(16000),
  }).then((response) => (response.ok ? response.json() : null))
    .then((data) => (Array.isArray(data?.candidates) ? data.candidates : []))
    .catch(() => []);
}

async function requestEdgePhotoCascade(item, options = {}) {
  const accessToken = options.accessToken;
  if (!accessToken) return { ok: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, offline: true };
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const gtin = String(item.gtin || '').trim();
  const valid = isValidEan(gtin);
  const erpDesc = String(item.erpDescription || item.ecommerceName || '').trim();
  const pageUrls = [
    ...(Array.isArray(item.photoPageUrls) ? item.photoPageUrls : []),
    item.photoPageUrl || '',
  ]
    .map((u) => String(u || '').trim())
    .filter((u, idx, arr) => /^https:\/\//i.test(u) && arr.indexOf(u) === idx);
  const pageUrl = pageUrls[0] || '';
  const { unitWeight } = extractUnitWeights(erpDesc);

  if (!valid && expandErpForSearch(erpDesc).length < 3 && pageUrls.length === 0) {
    return { ok: false };
  }

  try {
    const res = await fetchImpl(`${SUPABASE_URL}/functions/v1/ecommerce-enrich`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'search-photo',
        gtin: valid ? gtin : '',
        erpDesc,
        unitWeight,
        ...(pageUrl ? { pageUrl } : {}),
        ...(pageUrls.length > 1 ? { pageUrls } : {}),
      }),
      signal: AbortSignal.timeout(40000),
    });
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json().catch(() => null);
    if (!data || !Array.isArray(data.candidates)) return { ok: false };
    return { ok: true, data };
  } catch {
    return { ok: false, networkError: true };
  }
}

function imageIdentityFromUrl(url) {
  const path = String(url || '').split(/[?#]/)[0];
  return path.match(/\/arquivos\/ids\/(\d+)/i)?.[1] || path;
}

async function buildPhotoResultFromEdgeCascade(item, edgeData, options = {}) {
  const gtin = String(item.gtin || '').trim();
  const valid = isValidEan(gtin);
  const rawDesc = String(item.erpDescription || item.ecommerceName || '').trim();
  const candidates = Array.isArray(edgeData.candidates) ? edgeData.candidates : [];
  const allImageUrls = candidates.map((c) => c?.imageUrl).filter((u) => typeof u === 'string' && u.length > 0);
  const firstPageUrl = candidates.find((c) => typeof c?.pageUrl === 'string' && /^https:\/\//i.test(c.pageUrl))?.pageUrl || '';

  const baseDetails = [
    ...(!valid ? [gtin ? 'GTIN inválido/interno — busca pelo nome expandido' : 'GTIN ausente — busca pelo nome expandido'] : []),
  ];
  const rejectionReasons = [];
  const pushReject = (source, reason) => {
    const clean = String(reason || '').trim();
    if (!clean) return;
    const entry = source ? `Descartada (${source}): ${clean}` : `Descartada: ${clean}`;
    if (!rejectionReasons.includes(entry)) rejectionReasons.push(entry);
  };

  for (const cand of candidates) {
    const imgUrl = typeof cand?.imageUrl === 'string' ? cand.imageUrl.trim() : '';
    if (!imgUrl) continue;

    if (options.excludePhotoUrl && imgUrl === options.excludePhotoUrl) {
      continue;
    }

    if (rawDesc && cand.productTitle) {
      const compatCheck = checkPhotoCompatibility(rawDesc, cand.productTitle);
      if (compatCheck.status === 'mismatch') {
        pushReject(cand.source, compatCheck.label);
        continue;
      }
    }

    let dl = await fetchAndValidateImage(imgUrl, options);
    if ((!dl.ok || !dl.blob) && options.accessToken && validateProxyImageUrl(imgUrl).ok) {
      dl = await fetchImageViaEdgeProxy(imgUrl, options.accessToken, options.fetchImpl, {
        gtin: valid ? gtin : '',
        descHint: rawDesc,
        skipPixelCheck: options.skipPixelCheck,
        rejectLogos: options.rejectLogos,
        requireStudioEdges: options.requireStudioEdges,
      });
    }
    if (!dl.ok || !dl.blob) {
      pushReject(cand.source, dl.reason || 'falha ao validar imagem');
      continue;
    }

    const width = dl.width || Number(cand.width) || 0;
    const height = dl.height || Number(cand.height) || 0;
    const details = [...baseDetails];
    if (isLowResolution(width, height)) {
      details.push(`Resolução original baixa (${width}×${height}px)`);
    }

    const isCommunity = /Open(?:Pet)?FoodFacts|Cosmos/i.test(cand.source || '');
    const isShared = Array.isArray(cand.sharedImages) && cand.sharedImages.includes(imageIdentityFromUrl(imgUrl));
    const compat = rawDesc && cand.productTitle ? checkPhotoCompatibility(rawDesc, cand.productTitle) : { status: 'ok' };

    const confirmed = Boolean(
      valid &&
      cand.exact &&
      cand.skuTitleVerified !== false &&
      !isCommunity &&
      !isShared &&
      compat.status !== 'mismatch'
    );

    const reviewReason = isCommunity
      ? 'foto comunitária / banco aberto'
      : isShared
        ? 'imagem compartilhada entre variações'
        : 'busca expandida por nome e peso unitário';

    const allowGrounding = Boolean(
      edgeData.grounding?.officialTitle &&
      !isShared &&
      (confirmed || (!valid && compat.status === 'ok'))
    );

    const fileName = buildTargetPhotoFilename(item, dl.blob.type || 'image/jpeg');
    return {
      found: true,
      photoStatus: confirmed ? 'ok' : 'check',
      photoEvidence: confirmed ? 'gtin' : 'review',
      photoDarkBackground: Boolean(dl.darkBackground),
      photoSource: cand.source || '',
      photoTitle: cand.productTitle || '',
      photoUrl: imgUrl,
      photoPageUrl: cand.pageUrl || firstPageUrl || item.photoPageUrl || '',
      photoWidth: width,
      photoHeight: height,
      photoCompatLabel: confirmed ? 'Confirmada pelo GTIN' : `Para conferir — ${reviewReason}`,
      photoCompatDetails: details,
      photoCandidates: allImageUrls.length ? allImageUrls : [imgUrl],
      photoCandidateIndex: Math.max(0, allImageUrls.indexOf(imgUrl)),
      grounding: allowGrounding ? edgeData.grounding : null,
      file: new File([dl.blob], fileName, { type: dl.blob.type || 'image/jpeg' }),
    };
  }

  // Se uma página de produto foi localizada mas a loja bloqueou o download automático da imagem (ex.: Cloudflare)
  if (firstPageUrl) {
    const firstCand = candidates[0] || {};
    return {
      found: false,
      photoStatus: 'not_found',
      photoEvidence: '',
      photoDarkBackground: false,
      photoSource: firstCand.source || `${formatSourceHost(firstPageUrl) || 'Loja'} (Página encontrada)`,
      photoTitle: firstCand.productTitle || '',
      photoUrl: '',
      photoPageUrl: firstPageUrl,
      photoWidth: 0,
      photoHeight: 0,
      photoCompatLabel: rejectionReasons.length
        ? 'Foto descartada — abrir página encontrada'
        : 'Página encontrada — abrir para copiar foto',
      photoCompatDetails: [
        ...rejectionReasons.slice(0, 2),
        ...(rejectionReasons.length
          ? []
          : ['A loja bloqueou o download automático da imagem; use "Abrir página encontrada".']),
        ...baseDetails,
      ],
      photoCandidates: [],
      photoCandidateIndex: 0,
      grounding: edgeData.grounding || null,
      file: null,
    };
  }

  return {
    found: false,
    photoStatus: 'not_found',
    photoEvidence: '',
    photoDarkBackground: false,
    photoSource: '',
    photoTitle: '',
    photoUrl: '',
    photoPageUrl: item.photoPageUrl || '',
    photoWidth: 0,
    photoHeight: 0,
    photoCompatLabel: rejectionReasons.length ? 'Foto descartada — ver motivo' : 'Sem foto',
    photoCompatDetails: [
      ...(rejectionReasons.length ? rejectionReasons.slice(0, 2) : ['Produto não encontrado nos catálogos consultados']),
      ...baseDetails,
    ],
    photoCandidates: [],
    photoCandidateIndex: 0,
    grounding: edgeData.grounding || null,
    file: null,
  };
}

/**
 * Busca a foto oficial real do produto:
 * 1. Se autenticado no Supabase (e online), executa a cascata server-side `search-photo` em 4 níveis.
 * 2. Se offline, sem login ou se a Edge Function estiver indisponível, usa automaticamente a busca client-side local.
 */
export async function findOfficialPhotoForItem(item, options = {}) {
  const gtin = String(item.gtin || '').trim();
  const valid = isValidEan(gtin);

  if (options.accessToken) {
    const edgeRes = await requestEdgePhotoCascade(item, options);
    if (edgeRes.ok && edgeRes.data) {
      return buildPhotoResultFromEdgeCascade(item, edgeRes.data, options);
    }
  }

  const lookupCatalog = catalogLookup(options);
  const rawQuery = item.erpDescription || item.ecommerceName || '';
  const hasLegacyGuabi = /^GN\s+CAO\b/i.test(rawQuery) && /\bFRA\s*&\s*AR\s+INTE\b/i.test(rawQuery);
  const expectedSku = hasLegacyGuabi
    ? expandPhotoQuery(rawQuery)
    : expandErpForSearch(rawQuery) || expandPhotoQuery(rawQuery);

  const res = await searchProductImage(
    {
      ean: valid ? gtin : '',
      expectedSku,
      targetName: item.codSig || item.gtin,
      productName: expectedSku,
    },
    {
      ...options,
      lookupCatalog,
      lookupRetailPhotos: (code, title) => lookupRetailPhotos(code, title, options),
      verifySku: true,
    }
  );

  const details = [
    ...(!valid ? [gtin ? 'GTIN inválido — revisar código' : 'GTIN ausente — busca pelo nome'] : []),
    ...(res.conflicts || []),
    ...[...(res.failures || [])].map((host) => `Falha de consulta: ${host}`),
  ];
  if (!res.found || !res.blob) {
    return {
      found: false,
      photoStatus: res.failures?.size ? 'lookup_failed' : 'not_found',
      photoEvidence: '',
      photoSource: '',
      photoTitle: '',
      photoUrl: '',
      photoPageUrl: item.photoPageUrl || '',
      photoWidth: 0,
      photoHeight: 0,
      photoCompatLabel: res.failures?.size ? 'Consulta incompleta — fontes indisponíveis' : 'Sem foto',
      photoCompatDetails: [res.reason, ...details].filter(Boolean),
      photoCandidates: [],
      photoCandidateIndex: 0,
      grounding: null,
      file: null,
    };
  }

  if (isLowResolution(res.width, res.height)) {
    details.push(`Resolução original baixa (${res.width}×${res.height}px)`);
  }
  const fileName = buildTargetPhotoFilename(item, res.blob.type || 'image/jpeg');
  return {
    found: true,
    photoStatus: res.confirmed ? 'ok' : 'check',
    photoEvidence: res.confirmed ? 'gtin' : 'review',
    photoDarkBackground: Boolean(res.darkBackground),
    photoSource: res.source || '',
    photoTitle: res.matchedTitle || '',
    photoUrl: res.originalUrl || res.url || '',
    photoPageUrl: item.photoPageUrl || '',
    photoWidth: res.width || 0,
    photoHeight: res.height || 0,
    photoCompatLabel: res.confirmed ? 'Confirmada pelo GTIN' : `Para conferir — ${res.reviewReason}`,
    photoCompatDetails: details,
    photoCandidates: res.candidates || [],
    photoCandidateIndex: res.candidateIndex ?? 0,
    grounding: res.confirmed ? res.grounding || null : null,
    file: new File([res.blob], fileName, { type: res.blob.type || 'image/jpeg' }),
  };
}

/**
 * Proxy server-side via Supabase Edge Function (`proxy-image` com anti-SSRF):
 * aceita tanto URLs diretas de imagem quanto links de páginas HTML de produto (extraindo og:image / JSON-LD).
 */
export async function fetchImageViaEdgeProxy(rawUrl, accessToken, fetchImpl = globalThis.fetch, extraOptions = {}) {
  if (!accessToken) return { ok: false, reason: 'Sessão não autenticada para proxy.' };
  const check = validateProxyImageUrl(rawUrl);
  if (!check.ok) return { ok: false, reason: check.reason };

  try {
    const payload = { action: 'proxy-image', url: check.url };
    if (extraOptions.gtin && isValidEan(extraOptions.gtin)) {
      payload.gtin = String(extraOptions.gtin).trim();
    }
    if (extraOptions.descHint) {
      payload.descHint = String(extraOptions.descHint).slice(0, 200);
    }
    const res = await fetchImpl(`${SUPABASE_URL}/functions/v1/ecommerce-enrich`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => null);
      return { ok: false, reason: err?.error || `Proxy HTTP ${res.status}` };
    }
    const blob = await res.blob();
    if (!blob || blob.size < 1000) return { ok: false, reason: 'Imagem inválida retornada pelo proxy.' };

    const resolvedUrl = res.headers?.get?.('X-Resolved-Image-Url') || check.url;
    let productTitle = '';
    const encodedTitle = res.headers?.get?.('X-Product-Title') || '';
    if (encodedTitle) {
      try {
        productTitle = decodeURIComponent(encodedTitle);
      } catch {
        productTitle = encodedTitle;
      }
    }

    const decoded = await inspectDecodedBlob(blob, resolvedUrl, extraOptions);
    if (!decoded.ok) {
      return {
        ok: false,
        reason: decoded.reason || 'Imagem rejeitada na validação visual.',
        rejectedPlaceholder: decoded.rejectedPlaceholder,
        qualityRejected: decoded.qualityRejected,
      };
    }

    return {
      ok: true,
      blob,
      width: decoded.width || 0,
      height: decoded.height || 0,
      darkBackground: Boolean(decoded.darkBackground),
      url: resolvedUrl,
      pageUrl: resolvedUrl !== check.url ? check.url : '',
      productTitle,
    };
  } catch (err) {
    return { ok: false, reason: err?.message || 'Falha no proxy de imagem.' };
  }
}

/**
 * Carrega uma foto a partir de URL direta de imagem OU link de página de produto
 * (com fallback CORS via wsrv.nl e extração HTML/proxy na Edge Function)
 * e gera um File pronto para enviar ao Editor em Lote.
 */
export async function loadPhotoFromManualUrl(item, rawUrl, options = {}) {
  const url = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('Informe uma URL válida começando com http:// ou https://');
  }

  const pageLike = isLikelyHtmlPageUrl(url);
  let res = null;

  if (pageLike && options.accessToken) {
    res = await fetchImageViaEdgeProxy(url, options.accessToken, options.fetchImpl, {
      gtin: item.gtin,
      descHint: item.erpDescription || item.ecommerceName || '',
      skipPixelCheck: options.skipPixelCheck,
    });
    if (!res.ok || !res.blob) {
      const directFallback = await fetchAndValidateImage(url, options);
      if (directFallback.ok && directFallback.blob) res = directFallback;
    }
  } else {
    res = await fetchAndValidateImage(url, options);
    if ((!res.ok || !res.blob) && options.accessToken) {
      res = await fetchImageViaEdgeProxy(url, options.accessToken, options.fetchImpl, {
        gtin: item.gtin,
        descHint: item.erpDescription || item.ecommerceName || '',
        skipPixelCheck: options.skipPixelCheck,
      });
    }
  }

  if (!res?.ok || !res?.blob) {
    if (pageLike && !options.accessToken) {
      throw new Error(
        'Para extrair a foto automaticamente do link de uma página de produto, faça login em "Conta e equipe" ou cole a URL direta da imagem.'
      );
    }
    throw new Error(res?.reason || 'Não foi possível baixar a imagem desta URL.');
  }

  const fileName = buildTargetPhotoFilename(item, res.blob.type || 'image/jpeg');
  const file = new File([res.blob], fileName, { type: res.blob.type || 'image/jpeg' });
  const finalPhotoUrl = res.url || url;
  const compatContext = [res.productTitle, finalPhotoUrl, url].filter(Boolean).join(' ');
  const compat = checkPhotoCompatibility(item.erpDescription || item.ecommerceName, compatContext);
  const hostName = formatSourceHost(url);
  const sourceLabel = res.pageUrl && hostName ? `${hostName} (URL manual)` : 'URL manual';

  return {
    photoStatus: compat.status === 'mismatch' ? 'mismatch' : 'ok',
    photoSource: sourceLabel,
    photoTitle: res.productTitle || item.ecommerceName || item.erpDescription,
    photoUrl: finalPhotoUrl,
    photoPageUrl: res.pageUrl || (pageLike ? url : ''),
    photoWidth: res.width || 0,
    photoHeight: res.height || 0,
    photoCompatLabel: compat.status === 'mismatch' ? compat.label : 'Foto aprovada manualmente',
    photoCompatDetails: compat.details,
    file,
  };
}

/**
 * Envia um bloco de até 10 itens para a Edge Function ecommerce-enrich (Gemini Structured Outputs).
 */
export async function enrichBatchWithAi(batchItems, { erpLimit = 20, accessToken, fetchImpl = globalThis.fetch, onSource } = {}) {
  if (!accessToken) {
    throw new Error('AUTH_REQUIRED');
  }
  const rows = batchItems.slice(0, 10);
  const sources = [];
  const catalogRequests = new Map();
  function sourceFor(item) {
    const saved = savedProductData(item);
    if (saved || !isValidEan(item.gtin)) return saved;
    const key = JSON.stringify([item.gtin, item.erpDescription]);
    if (!catalogRequests.has(key)) {
      catalogRequests.set(key, findProductDataForItem(item, { accessToken, fetchImpl }));
    }
    return catalogRequests.get(key);
  }
  for (let start = 0; start < rows.length; start += 2) {
    sources.push(...await Promise.all(rows.slice(start, start + 2).map(sourceFor)));
  }
  if (onSource) {
    for (const [index, source] of sources.entries()) {
      if (source?.officialTitle) await onSource(rows[index], source);
    }
  }
  const payload = {
    action: 'enrich',
    items: rows.map((it, index) => ({
      codSig: it.id || it.codSig,
      gtin: it.gtin || '',
      erpDesc: productReference(it.erpDescription, sources[index]),
      erpMaxChars: erpLimit,
      wmsRule: it.wmsRule || '',
      grounding: sources[index],
    })),
  };

  const res = await fetchImpl(`${SUPABASE_URL}/functions/v1/ecommerce-enrich`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(json?.error || `Erro na Edge Function (HTTP ${res.status}).`);
  }
  if (!Array.isArray(json?.items)) return [];
  const pending = new Map(payload.items.map((it, index) => [it.codSig, index]));
  return json.items.flatMap((result) => {
    const index = pending.get(result?.codSig);
    if (index === undefined) return [];
    pending.delete(result.codSig);
    const input = payload.items[index];
    const fields = validateAiFields(result, input.erpDesc, erpLimit, input.grounding);
    return [{ ...fields, grounding: input.grounding, itemId: rows[index].id, codSig: rows[index].codSig || input.codSig }];
  });
}

/**
 * Converte um arquivo local / imagem colada via Ctrl+V em um File renomeado como <COD_SIG>.jpg.
 */
export function wrapManualFileForItem(item, rawFile) {
  const mime = rawFile.type || 'image/jpeg';
  const fileName = buildTargetPhotoFilename(item, mime);
  const file = new File([rawFile], fileName, { type: mime });
  return {
    photoStatus: 'ok',
    photoSource: 'Arquivo / Ctrl+V',
    photoTitle: rawFile.name || fileName,
    photoUrl: '',
    photoPageUrl: '',
    photoCompatLabel: 'Foto manual carregada',
    photoCompatDetails: [],
    file,
  };
}

export async function searchWebForItem(item, { accessToken, fetchImpl = globalThis.fetch } = {}) {
  const res = await fetchImpl(SUPABASE_URL + '/functions/v1/ecommerce-enrich', {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action: 'search-web', gtin: item.gtin, title: item.erpDescription || item.ecommerceName }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Falha na pesquisa web.');
  return (Array.isArray(data.results) ? data.results : []).flatMap((row) => {
    try {
      const url = new URL(row.url);
      return url.protocol === 'https:' && !url.username && !url.password && typeof row.title === 'string'
        ? [{ url: url.href, title: row.title }]
        : [];
    } catch {
      return [];
    }
  });
}

/**
 * Padroniza (800x600 fundo branco com respiro 84%, ou tamanho original) e exporta as fotos
 * prontas da Ficha E-commerce como <COD_SIG>.jpg em um ZIP — com mesclagem opcional de ZIP base.
 */
export async function exportFichaPhotosZip(items, sessionPhotos, options = {}) {
  const {
    resizeEnabled = true,
    enhanceHd = true,
    preferNew = true,
    width = 800,
    height = 600,
    padMargin = 8, // 8% em cada lado = 84% de preenchimento da embalagem
    quality = 0.94,
    baseZipFile = null,
    includeCheck = true,
    accessToken = null,
    onProgress = null,
  } = options;

  const allowedStatuses = includeCheck ? ['ok', 'check'] : ['ok'];
  const targets = items.filter(
    (it) => allowedStatuses.includes(it.photoStatus) && (sessionPhotos.has(it.id) || Boolean(it.photoUrl))
  );

  let baseEntries = [];
  if (baseZipFile) {
    baseEntries = await readZipEntries(baseZipFile);
  }

  const newEntries = [];
  let failedCount = 0;

  const cfg = resizeEnabled
    ? {
        enabled: true,
        mode: 'pad',
        width,
        height,
        padMargin,
        bgColor: '#ffffff',
        noUpscale: false,
        format: 'image/jpeg',
        quality,
        autoTrim: Boolean(enhanceHd),
        stripSideBanner: Boolean(enhanceHd),
        enhanceQuality: Boolean(enhanceHd),
        adaptiveEnhance: false,
        transparentBg: false,
      }
    : {
        enabled: false,
        format: 'image/jpeg',
        quality,
        bgColor: '#ffffff',
        autoTrim: false,
        stripSideBanner: false,
        enhanceQuality: false,
        adaptiveEnhance: false,
        transparentBg: false,
      };

  for (let i = 0; i < targets.length; i++) {
    const it = targets[i];
    if (typeof onProgress === 'function') {
      onProgress(i + 1, targets.length, it);
    }

    let file = sessionPhotos.get(it.id)?.file || null;
    if (!file && it.photoUrl) {
      let dl = await fetchAndValidateImage(it.photoUrl);
      if ((!dl.ok || !dl.blob) && accessToken) {
        dl = await fetchImageViaEdgeProxy(it.photoUrl, accessToken, globalThis.fetch, {
          gtin: it.gtin,
          descHint: it.erpDescription || it.ecommerceName || '',
        });
      }
      if (dl.ok && dl.blob) {
        const fname = buildTargetPhotoFilename(it, dl.blob.type || 'image/jpeg');
        file = new File([dl.blob], fname, { type: dl.blob.type || 'image/jpeg' });
      }
    }

    if (!file) {
      failedCount++;
      continue;
    }

    const objectUrl = URL.createObjectURL(file);
    try {
      const bytes = await processImageToBytes(
        {
          file,
          url: objectUrl,
          photoEdit: it.photoDarkBackground ? { removeDark: true } : undefined,
        },
        cfg
      );
      newEntries.push({
        name: buildTargetPhotoFilename(it, 'image/jpeg'),
        data: bytes,
      });
    } catch {
      failedCount++;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  const merged = mergeZipEntries(baseEntries, newEntries, { preferNew });
  const blob = buildZipBlob(merged.entries);
  return {
    blob,
    baseCount: merged.baseCount,
    addedCount: merged.addedCount,
    replacedCount: merged.replacedCount || 0,
    totalCount: merged.entries.length,
    failedCount,
  };
}
