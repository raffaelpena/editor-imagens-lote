import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../cloud/config.js';

export async function prepareGeminiPhoto(file, { maxSide = 1600, createBitmap = createImageBitmap, createCanvas = () => document.createElement('canvas') } = {}) {
  const bitmap = await createBitmap(file);
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = createCanvas();
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Falha ao preparar foto')), 'image/jpeg', 0.88));
    if (blob.size > 4_000_000) throw new Error('Foto grande demais para análise. Reduza a imagem antes.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { imageBase64: btoa(binary), mimeType: 'image/jpeg' };
  } finally {
    bitmap.close?.();
  }
}

export async function requestGeminiPhoto(file, action, accessToken, { fetchImpl = fetch, prepare = prepareGeminiPhoto } = {}) {
  if (!accessToken) throw new Error('Entre em Conta e equipe para usar o Gemini.');
  if (!['analyze-photo', 'improve-photo'].includes(action)) throw new Error('Ação inválida.');
  const image = await prepare(file, { maxSide: action === 'analyze-photo' ? 1024 : 1600 });
  const response = await fetchImpl(`${SUPABASE_URL}/functions/v1/ecommerce-enrich`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...image }),
    signal: AbortSignal.timeout(action === 'improve-photo' ? 90000 : 45000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Gemini indisponível (HTTP ${response.status}).`);
  if (action === 'analyze-photo') return result;
  if (!/^image\/(png|jpeg|webp)$/.test(result.mimeType || '') || !/^[A-Za-z0-9+/=]+$/.test(result.imageBase64 || '')) {
    throw new Error('O Gemini não retornou uma imagem válida.');
  }
  const binary = atob(result.imageBase64);
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return new File([bytes], 'gemini-melhorada.png', { type: result.mimeType });
}
