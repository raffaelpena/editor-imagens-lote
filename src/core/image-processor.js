// Core Canvas image resizing, e-commerce auto-trim / banner cleanup and format conversion logic

import { splitFilename } from './rules.js';

/**
 * Finds contiguous active segments from a 1D count array where count >= minActive.
 * Merges segments separated by gaps smaller than minGap.
 */
function findSegments(counts, minActive, minGap) {
  const raw = [];
  let start = -1;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] >= minActive) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      raw.push({ start, end: i - 1 });
      start = -1;
    }
  }
  if (start !== -1) raw.push({ start, end: counts.length - 1 });
  if (raw.length <= 1) return raw;

  const merged = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = merged[merged.length - 1];
    if (raw[i].start - prev.end - 1 < minGap) {
      prev.end = raw[i].end;
    } else {
      merged.push(raw[i]);
    }
  }
  return merged;
}

/**
 * Detects the clean product bounding box in an RGBA pixel buffer.
 * - Trims near-white / transparent outer margins (Example 1 & Example 2).
 * - Filters tiny disconnected noise/hanger-hook artifacts (Example 1).
 * - Optionally strips disconnected promotional sidebars/banners on left or right edges (Example 3).
 *
 * Returns { sx, sy, sw, sh, trimmed, bannerStripped }.
 */
export function detectContentBounds(rgba, width, height, options = {}) {
  const full = { sx: 0, sy: 0, sw: width, sh: height, trimmed: false, bannerStripped: false };
  if (!rgba || width < 4 || height < 4) return full;

  const whiteThreshold = options.whiteThreshold ?? 242;
  const alphaThreshold = options.alphaThreshold ?? 15;
  const stripSideBanner = options.stripSideBanner ?? false;

  const isContent = (idx) => {
    const a = rgba[idx + 3];
    if (a <= alphaThreshold) return false;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    if (r >= whiteThreshold && g >= whiteThreshold && b >= whiteThreshold) return false;
    // Also treat very faint near-white neutral JPEG compression artifacts (e.g. RGB 233..241) as white background
    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    if (minC >= 232 && maxC - minC <= 12) return false;
    return true;
  };

  // 1. Horizontal (column) projection to optionally strip disconnected left/right side banners
  const colCounts = new Int32Array(width);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (isContent(rowOff + x * 4)) colCounts[x]++;
    }
  }

  let left = 0;
  let right = width - 1;
  let bannerStripped = false;

  const minColPx = Math.max(2, Math.round(height * 0.012));
  const minColGap = Math.max(4, Math.round(width * 0.015));
  const colSegs = findSegments(colCounts, minColPx, minColGap);

  if (colSegs.length === 0) return full;

  if (stripSideBanner && colSegs.length >= 2) {
    // Score each horizontal segment by total non-white pixels (mass)
    const segInfo = colSegs.map((seg) => {
      let mass = 0;
      let tallCols = 0;
      const segW = seg.end - seg.start + 1;
      for (let x = seg.start; x <= seg.end; x++) {
        mass += colCounts[x];
        if (colCounts[x] >= height * 0.72) tallCols++;
      }
      return {
        ...seg,
        width: segW,
        mass,
        tallRatio: tallCols / segW,
        touchesLeft: seg.start <= Math.max(4, Math.round(width * 0.03)),
        touchesRight: seg.end >= width - 1 - Math.max(4, Math.round(width * 0.03)),
      };
    });

    // Find the main product segment (largest mass / widest interior segment)
    let bestIdx = 0;
    for (let i = 1; i < segInfo.length; i++) {
      if (segInfo[i].width > segInfo[bestIdx].width) bestIdx = i;
    }
    const mainSeg = segInfo[bestIdx];

    // Drop left/right edge promotional banners: narrower than main product, tall/rectangular, separated by a clean white valley
    const kept = segInfo.filter((seg, idx) => {
      if (idx === bestIdx) return true;
      const isEdgeBanner =
        (seg.touchesLeft || seg.touchesRight) &&
        seg.width <= width * 0.38 &&
        seg.width < mainSeg.width * 0.92 &&
        seg.tallRatio >= 0.55;
      if (isEdgeBanner) {
        bannerStripped = true;
        return false;
      }
      // Also drop tiny disconnected edge specks (<2.5% width)
      if (seg.width < width * 0.025 && seg.mass < mainSeg.mass * 0.03) {
        return false;
      }
      return true;
    });

    if (kept.length > 0) {
      left = kept[0].start;
      right = kept[kept.length - 1].end;
    } else {
      left = mainSeg.start;
      right = mainSeg.end;
    }
  } else {
    // Keep main horizontal range, dropping tiny disconnected noise specks (<2% width & <2% mass)
    let maxMass = 0;
    const masses = colSegs.map((seg) => {
      let m = 0;
      for (let x = seg.start; x <= seg.end; x++) m += colCounts[x];
      if (m > maxMass) maxMass = m;
      return m;
    });
    const kept = colSegs.filter((seg, i) => {
      const segW = seg.end - seg.start + 1;
      return !(segW < width * 0.025 && masses[i] < maxMass * 0.02);
    });
    const useSegs = kept.length ? kept : colSegs;
    left = useSegs[0].start;
    right = useSegs[useSegs.length - 1].end;
  }

  // 2. Vertical (row) projection within [left..right] — trims white margins & tiny hanger artifacts
  const cropW = right - left + 1;
  const rowCounts = new Int32Array(height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4;
    let c = 0;
    for (let x = left; x <= right; x++) {
      if (isContent(rowOff + x * 4)) c++;
    }
    rowCounts[y] = c;
  }

  const minRowPx = Math.max(2, Math.round(cropW * 0.015));
  const minRowGap = Math.max(3, Math.round(height * 0.012));
  const rowSegs = findSegments(rowCounts, minRowPx, minRowGap);

  if (rowSegs.length === 0) return full;

  let maxRowMass = 0;
  const rowMasses = rowSegs.map((seg) => {
    let m = 0;
    for (let y = seg.start; y <= seg.end; y++) m += rowCounts[y];
    if (m > maxRowMass) maxRowMass = m;
    return m;
  });

  // Drop tiny disconnected top/bottom artifacts (e.g., hanger hook in Example 1)
  const keptRows = rowSegs.filter((seg, i) => {
    const segH = seg.end - seg.start + 1;
    return !(segH < height * 0.06 && rowMasses[i] < maxRowMass * 0.03);
  });
  const useRowSegs = keptRows.length ? keptRows : rowSegs;
  let top = useRowSegs[0].start;
  let bottom = useRowSegs[useRowSegs.length - 1].end;

  // 3. Tighten left/right strictly within [top..bottom] ignoring single stray compression specks
  const tightMinColPx = Math.max(2, Math.round((bottom - top + 1) * 0.012));
  let tightLeft = right;
  let tightRight = left;
  for (let x = left; x <= right; x++) {
    let colHits = 0;
    for (let y = top; y <= bottom; y++) {
      if (isContent((y * width + x) * 4)) {
        colHits++;
        if (colHits >= tightMinColPx) break;
      }
    }
    if (colHits >= tightMinColPx) {
      if (x < tightLeft) tightLeft = x;
      if (x > tightRight) tightRight = x;
    }
  }
  if (tightLeft <= tightRight) {
    left = tightLeft;
    right = tightRight;
  }

  const sw = Math.max(1, right - left + 1);
  const sh = Math.max(1, bottom - top + 1);

  // Safety guard: never collapse to a tiny sliver (<5% of both dimensions)
  if (sw < width * 0.05 && sh < height * 0.05) return full;

  const trimmed = left > 0 || top > 0 || sw < width || sh < height;
  return { sx: left, sy: top, sw, sh, trimmed, bannerStripped };
}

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

function measureImageCrop(imageEl, cfg) {
  const natW = imageEl.naturalWidth;
  const natH = imageEl.naturalHeight;
  if (!cfg.autoTrim && !cfg.stripSideBanner) {
    return { sx: 0, sy: 0, sw: natW, sh: natH, trimmed: false, bannerStripped: false };
  }

  // Analyze on a downscaled offscreen canvas (max 512px) for speed, then map back to natural coordinates
  const maxDim = 512;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const anaW = Math.max(4, Math.round(natW * scale));
  const anaH = Math.max(4, Math.round(natH * scale));

  const tmp = document.createElement('canvas');
  tmp.width = anaW;
  tmp.height = anaH;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(imageEl, 0, 0, anaW, anaH);
  const { data } = tctx.getImageData(0, 0, anaW, anaH);

  const bounds = detectContentBounds(data, anaW, anaH, {
    stripSideBanner: Boolean(cfg.stripSideBanner),
  });

  if (!bounds.trimmed && !bounds.bannerStripped) {
    return { sx: 0, sy: 0, sw: natW, sh: natH, trimmed: false, bannerStripped: false };
  }

  const inv = 1 / scale;
  const sx = Math.max(0, Math.min(natW - 1, Math.floor(bounds.sx * inv)));
  const sy = Math.max(0, Math.min(natH - 1, Math.floor(bounds.sy * inv)));
  const sw = Math.max(1, Math.min(natW - sx, Math.ceil(bounds.sw * inv)));
  const sh = Math.max(1, Math.min(natH - sy, Math.ceil(bounds.sh * inv)));

  return { sx, sy, sw, sh, trimmed: bounds.trimmed, bannerStripped: bounds.bannerStripped };
}

export async function renderToCanvas(imgObj, canvas, cfg) {
  const imageEl = await loadImageElement(imgObj.url);
  const crop = measureImageCrop(imageEl, cfg);
  const dims = computeTargetDimensions(crop.sw, crop.sh, cfg);

  // Compose source crop + target dims
  const finalSx = crop.sx + dims.sx;
  const finalSy = crop.sy + dims.sy;
  const finalSw = dims.sw;
  const finalSh = dims.sh;

  canvas.width = dims.outW;
  canvas.height = dims.outH;

  const ctx = canvas.getContext('2d');
  const mime = resolveMimeType(imgObj.file, cfg.format);
  // Apply white/opaque background across ALL resize modes unless transparentBg is explicitly checked
  const needsOpaqueBg = mime === 'image/jpeg' || (cfg.enabled && !cfg.transparentBg);

  if (needsOpaqueBg) {
    ctx.fillStyle = cfg.bgColor || '#ffffff';
    ctx.fillRect(0, 0, dims.outW, dims.outH);
  } else {
    ctx.clearRect(0, 0, dims.outW, dims.outH);
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(imageEl, finalSx, finalSy, finalSw, finalSh, dims.drawX, dims.drawY, dims.drawW, dims.drawH);

  return {
    dims: { ...dims, sx: finalSx, sy: finalSy, sw: finalSw, sh: finalSh },
    mime,
    crop,
  };
}

export async function processImageToBytes(imgObj, cfg) {
  // Fast path: if resize, autoTrim and stripSideBanner are OFF and output format is original, keep exact original bytes!
  if (!cfg.enabled && !cfg.autoTrim && !cfg.stripSideBanner && cfg.format === 'original') {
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
