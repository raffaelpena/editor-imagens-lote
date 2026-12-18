// Serviço de busca de fotos reais, conferência de peso/variante e preparo de arquivo <COD_SIG>.jpg para o Editor em Lote

import { sanitizeFilenamePart } from '../core/rules.js';
import {
  searchProductImage,
  fetchAndValidateImage,
  isLowResolution,
} from '../core/image-fetcher.js';
import { checkPhotoCompatibility } from './wms-rules.js';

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
  const parts = [item.gtin, item.ecommerceName || item.erpDescription].filter(Boolean);
  return `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(parts.join(' '))}`;
}

/**
 * Busca a foto oficial real do produto via src/core/image-fetcher.js
 * e executa conferência de compatibilidade de peso e variante contra a Descrição ERP.
 */
export async function findOfficialPhotoForItem(item, options = {}) {
  const res = await searchProductImage(
    {
      ean: item.gtin,
      targetName: item.codSig || item.gtin,
      productName: item.ecommerceName || item.erpDescription,
    },
    options
  );

  if (!res.found || !res.blob) {
    return {
      found: false,
      photoStatus: 'not_found',
      photoSource: '',
      photoTitle: '',
      photoUrl: '',
      photoWidth: 0,
      photoHeight: 0,
      photoCompatLabel: res.reason || 'Foto oficial não encontrada',
      photoCompatDetails: [],
      photoCandidates: [],
      photoCandidateIndex: 0,
      file: null,
    };
  }

  const compat = checkPhotoCompatibility(
    item.erpDescription || item.ecommerceName,
    `${res.matchedTitle || ''} ${res.originalUrl || ''}`
  );

  const lowRes = isLowResolution(res.width, res.height);
  const details = [...compat.details];
  if (lowRes) {
    details.push(`Resolução original baixa (${res.width}×${res.height}px)`);
  }

  const fileName = buildTargetPhotoFilename(item, res.blob.type || 'image/jpeg');
  const file = new File([res.blob], fileName, { type: res.blob.type || 'image/jpeg' });

  return {
    found: true,
    photoStatus: compat.status, // 'ok' | 'check' | 'mismatch'
    photoSource: res.source || '',
    photoTitle: res.matchedTitle || '',
    photoUrl: res.originalUrl || res.url || '',
    photoWidth: res.width || 0,
    photoHeight: res.height || 0,
    photoCompatLabel: compat.label,
    photoCompatDetails: details,
    photoCandidates: res.candidates || [],
    photoCandidateIndex: res.candidateIndex ?? 0,
    file,
  };
}

/**
 * Carrega uma foto a partir de URL colada manualmente (com fallback CORS via wsrv.nl)
 * e gera um File pronto para enviar ao Editor em Lote.
 */
export async function loadPhotoFromManualUrl(item, rawUrl, options = {}) {
  const url = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('Informe uma URL válida começando com http:// ou https://');
  }
  const res = await fetchAndValidateImage(url, options);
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
