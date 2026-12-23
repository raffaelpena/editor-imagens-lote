import { expandPhotoQuery } from '../core/sku.js';
import { validGtin } from '../catalog/model.js';
import { validateAiFields, savedProductData, productReference } from './model.js';
// Serviço de busca de fotos reais, conferência de peso/variante e preparo de arquivo <COD_SIG>.jpg para o Editor em Lote

import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../cloud/config.js';
import { sanitizeFilenamePart } from '../core/rules.js';
import {
  searchProductImage,
  lookupProductData,
  fetchAndValidateImage,
  isLowResolution,
} from '../core/image-fetcher.js';
import { checkPhotoCompatibility } from './wms-rules.js';
import { validateProxyImageUrl } from './ssrf-guard.js';

/**
 * Monta o nome de arquivo padrão para envio ao Editor em Lote: <COD_SIG>.jpg (ou <GTIN>.jpg se não houver COD SIG).
 */
export function buildTargetPhotoFilename(item, mime = 'image/jpeg') {
  const base = sanitizeFilenamePart(item.codSig || item.gtin || item.erpShortName || 'produto');
  const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
  return `${base}${ext}`;
}

/**
 * Monta uma URL de busca pronta no Google Imagens para fallback manual.
 */
export function buildGoogleImagesUrl(item) {
  const parts = [item.gtin, expandPhotoQuery(item.erpDescription || item.ecommerceName)].filter(Boolean);
  return `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(parts.join(' '))}`;
}

function catalogLookup(options) {
  // Alguns catálogos VTEX bloqueiam consultas diretas pelo navegador.
  return async (gtin, store) => {
    if (!options.accessToken) return null;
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

export function findProductDataForItem(item, options = {}) {
  return lookupProductData(item.gtin, {
    fetchImpl: options.fetchImpl,
    lookupCatalog: catalogLookup(options),
    expectedSku: item.erpDescription,
  });
}

export function lookupRetailPhotos(gtin, title, { accessToken, fetchImpl = globalThis.fetch } = {}) {
  if (!accessToken || !title) return Promise.resolve([]);
  return fetchImpl(`${SUPABASE_URL}/functions/v1/ecommerce-enrich`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'lookup-retail-photo', gtin, title }),
    signal: AbortSignal.timeout(16000),
  }).then(response => response.ok ? response.json() : null)
    .then(data => Array.isArray(data?.candidates) ? data.candidates : [])
    .catch(() => []);
}

/**
 * Busca a foto oficial real do produto via src/core/image-fetcher.js
 * e executa conferência de compatibilidade de peso e variante contra a Descrição ERP.
 */
export async function findOfficialPhotoForItem(item, options = {}) {
  const lookupCatalog = catalogLookup(options);
  const gtin = String(item.gtin || '').trim();
  const valid = validGtin(gtin);
  const expectedSku = expandPhotoQuery(item.erpDescription || item.ecommerceName);
  const res = await searchProductImage(
    {
      ean: valid ? gtin : '',
      expectedSku,
      targetName: item.codSig || item.gtin,
      productName: expectedSku,
    },
    { ...options, lookupCatalog, lookupRetailPhotos: (code, title) => lookupRetailPhotos(code, title, options), verifySku: true }
  );

  const details = [
    ...(!valid ? [gtin ? 'GTIN inválido — revisar código' : 'GTIN ausente — busca pelo nome'] : []),
    ...(res.conflicts || []),
    ...[...(res.failures || [])].map(host => `Falha de consulta: ${host}`),
  ];
  if (!res.found || !res.blob) {
    return {
      found: false,
      photoStatus: res.failures?.size ? 'lookup_failed' : 'not_found',
      photoEvidence: '',
      photoSource: '',
      photoTitle: '',
      photoUrl: '',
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
 * Fallback CORS via Supabase Edge Function (proxy-image com validação anti-SSRF).
 */
export async function fetchImageViaEdgeProxy(rawUrl, accessToken, fetchImpl = globalThis.fetch) {
  if (!accessToken) return { ok: false, reason: 'Sessão não autenticada para proxy.' };
  const check = validateProxyImageUrl(rawUrl);
  if (!check.ok) return { ok: false, reason: check.reason };

  try {
    const res = await fetchImpl(`${SUPABASE_URL}/functions/v1/ecommerce-enrich`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'proxy-image', url: check.url }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => null);
      return { ok: false, reason: err?.error || `Proxy HTTP ${res.status}` };
    }
    const blob = await res.blob();
    if (!blob || blob.size < 1500) return { ok: false, reason: 'Imagem inválida retornada pelo proxy.' };
    return { ok: true, blob, width: 0, height: 0, url: check.url };
  } catch (err) {
    return { ok: false, reason: err?.message || 'Falha no proxy de imagem.' };
  }
}

/**
 * Carrega uma foto a partir de URL colada manualmente (com fallback CORS via wsrv.nl e Edge Function proxy-image)
 * e gera um File pronto para enviar ao Editor em Lote.
 */
export async function loadPhotoFromManualUrl(item, rawUrl, options = {}) {
  const url = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('Informe uma URL válida começando com http:// ou https://');
  }
  let res = await fetchAndValidateImage(url, options);
  if ((!res.ok || !res.blob) && options.accessToken) {
    res = await fetchImageViaEdgeProxy(url, options.accessToken, options.fetchImpl);
  }
  if (!res.ok || !res.blob) {
    throw new Error(res.reason || 'Não foi possível baixar a imagem desta URL.');
  }
  const fileName = buildTargetPhotoFilename(item, res.blob.type || 'image/jpeg');
  const file = new File([res.blob], fileName, { type: res.blob.type || 'image/jpeg' });
  const compat = checkPhotoCompatibility(item.erpDescription || item.ecommerceName, url);

  return {
    photoStatus: compat.status === 'mismatch' ? 'mismatch' : 'ok',
    photoSource: 'URL manual',
    photoTitle: item.ecommerceName || item.erpDescription,
    photoUrl: url,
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
    if (saved || !item.gtin) return saved;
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
      // O identificador da linha é único mesmo em importações com SIG repetido.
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
  return json.items.flatMap(result => {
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
  return (Array.isArray(data.results) ? data.results : []).flatMap(row => {
    try {
      const url = new URL(row.url);
      return url.protocol === 'https:' && !url.username && !url.password && typeof row.title === 'string'
        ? [{ url: url.href, title: row.title }] : [];
    } catch {
      return [];
    }
  });
}
