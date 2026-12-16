// Core Canvas image resizing and format conversion logic
// Extracted 1:1 from the original monolithic index.html (commit 80be796)

import { splitFilename } from './rules.js';

export function computeTargetDimensions(srcW, srcH, cfg) {
  if (!cfg.enabled) {
    return { outW: srcW, outH: srcH, drawX: 0, drawY: 0, drawW: srcW, drawH: srcH, sx: 0, sy: 0, sw: srcW, sh: srcH };
  }

  if (cfg.mode === 'percent') {
    const factor = cfg.percent / 100;
    const outW = Math.max(1, Math.round(srcW * factor));
    const outH = Math.max(1, Math.round(srcH * factor));
    return { outW, outH, drawX: 0, drawY: 0, drawW: outW, drawH: outH, sx: 0, sy: 0, sw: srcW, sh: srcH };
  }

  let tw = cfg.width;
  let th = cfg.height;
  if (!tw && !th) {
    return { outW: srcW, outH: srcH, drawX: 0, drawY: 0, drawW: srcW, drawH: srcH, sx: 0, sy: 0, sw: srcW, sh: srcH };
  }
  if (tw && !th) th = Math.max(1, Math.round((tw / srcW) * srcH));
  if (!tw && th) tw = Math.max(1, Math.round((th / srcH) * srcW));

  if (cfg.mode === 'fit') {
    let scale = Math.min(tw / srcW, th / srcH);
    if (cfg.noUpscale && scale > 1) scale = 1;
    const outW = Math.max(1, Math.round(srcW * scale));
    const outH = Math.max(1, Math.round(srcH * scale));
    return { outW, outH, drawX: 0, drawY: 0, drawW: outW, drawH: outH, sx: 0, sy: 0, sw: srcW, sh: srcH };
  }

  if (cfg.mode === 'pad') {
    const marginFactor = 1 - (cfg.padMargin * 2) / 100;
    const availW = Math.max(1, tw * marginFactor);
    const availH = Math.max(1, th * marginFactor);
    let scale = Math.min(availW / srcW, availH / srcH);
    if (cfg.noUpscale && scale > 1) scale = 1;
    const drawW = Math.max(1, Math.round(srcW * scale));
    const drawH = Math.max(1, Math.round(srcH * scale));
    const drawX = Math.round((tw - drawW) / 2);
    const drawY = Math.round((th - drawH) / 2);
    return { outW: tw, outH: th, drawX, drawY, drawW, drawH, sx: 0, sy: 0, sw: srcW, sh: srcH };
  }

  if (cfg.mode === 'cover') {
    const srcRatio = srcW / srcH;
    const dstRatio = tw / th;
    let sx = 0;
    let sy = 0;
    let sw = srcW;
    let sh = srcH;
    if (srcRatio > dstRatio) {
      sw = srcH * dstRatio;
      sx = (srcW - sw) / 2;
    } else {
      sh = srcW / dstRatio;
      sy = (srcH - sh) / 2;
    }
    return { outW: tw, outH: th, drawX: 0, drawY: 0, drawW: tw, drawH: th, sx, sy, sw, sh };
  }

  // stretch
  return { outW: tw, outH: th, drawX: 0, drawY: 0, drawW: tw, drawH: th, sx: 0, sy: 0, sw: srcW, sh: srcH };
}

export function resolveMimeType(file, cfgFormat) {
  if (cfgFormat !== 'original') return cfgFormat;
  if (file.type === 'image/jpeg' || file.type === 'image/png' || file.type === 'image/webp') {
    return file.type;
  }
  const ext = splitFilename(file.name).ext.toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

export function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Falha ao carregar imagem'));
    image.src = url;
  });
}

export async function renderToCanvas(imgObj, canvas, cfg) {
  const imageEl = await loadImageElement(imgObj.url);
  const dims = computeTargetDimensions(imageEl.naturalWidth, imageEl.naturalHeight, cfg);
  canvas.width = dims.outW;
  canvas.height = dims.outH;

  const ctx = canvas.getContext('2d');
  const mime = resolveMimeType(imgObj.file, cfg.format);
  const needsOpaqueBg = mime === 'image/jpeg' || (cfg.enabled && cfg.mode === 'pad' && !cfg.transparentBg);

  if (needsOpaqueBg) {
    ctx.fillStyle = cfg.bgColor || '#ffffff';
    ctx.fillRect(0, 0, dims.outW, dims.outH);
  } else {
    ctx.clearRect(0, 0, dims.outW, dims.outH);
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(imageEl, dims.sx, dims.sy, dims.sw, dims.sh, dims.drawX, dims.drawY, dims.drawW, dims.drawH);

  return { dims, mime };
}

export async function processImageToBytes(imgObj, cfg) {
  // Fast path: if resize is OFF and output format is original, keep exact original bytes!
  if (!cfg.enabled && cfg.format === 'original') {
    const buf = await imgObj.file.arrayBuffer();
    return new Uint8Array(buf);
  }

  const canvas = document.createElement('canvas');
  const { mime } = await renderToCanvas(imgObj, canvas, cfg);
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Falha ao exportar imagem'))),
      mime,
      mime === 'image/png' ? undefined : cfg.quality
    );
  });
  const buf = await blob.arrayBuffer();
  return new Uint8Array(buf);
}
