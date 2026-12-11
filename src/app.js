// Main UI controller for the batch image editor
// Preserves 100% of original behavior while delegating pure logic to src/core/*

import {
  SAMPLE_RULES,
  parseSideBySideText,
  parseCombinedText,
  countDuplicateFromKeys,
  detectTwoColumnPaste,
  computeMatchWithRules,
  countSwappedMatches,
} from './core/rules.js';
import {
  computeTargetDimensions,
  resolveMimeType,
  loadImageElement,
  renderToCanvas,
  processImageToBytes,
} from './core/image-processor.js';
import { buildZipBlob, deduplicateName } from './core/zip-builder.js';
import { buildCsvReport, formatBytes, escapeHtml } from './core/csv-exporter.js';

// ============================================================
// STATE
// ============================================================
const state = {
  inputMode: 'sideBySide', // 'sideBySide' | 'excel'
  rules: [], // [{ from: '7891242457058', to: '004636-1' }]
  images: [], // [{ id, file, url, name, size, width, height, customName: null }]
  filter: 'all',
  search: '',
  previewItemId: null,
};

let nextId = 1;

// ============================================================
// DOM ELEMENTS
// ============================================================
const el = {
  headerSummary: document.getElementById('headerSummary'),
  tabSideBySide: document.getElementById('tabSideBySide'),
  tabExcelPaste: document.getElementById('tabExcelPaste'),
  modeSideBySide: document.getElementById('modeSideBySide'),
  modeExcelPaste: document.getElementById('modeExcelPaste'),
  fromList: document.getElementById('fromList'),
  toList: document.getElementById('toList'),
  combinedList: document.getElementById('combinedList'),
  leftCount: document.getElementById('leftCount'),
  rightCount: document.getElementById('rightCount'),
  combinedCount: document.getElementById('combinedCount'),
  rulesStats: document.getElementById('rulesStats'),
  btnSwapCols: document.getElementById('btnSwapCols'),
  btnLoadSample: document.getElementById('btnLoadSample'),
  btnClearList: document.getElementById('btnClearList'),
  optIgnoreExt: document.getElementById('optIgnoreExt'),
  optPartialMatch: document.getElementById('optPartialMatch'),
  optOnlyMatched: document.getElementById('optOnlyMatched'),

  optEnableResize: document.getElementById('optEnableResize'),
  resizeControls: document.getElementById('resizeControls'),
  presetContainer: document.getElementById('presetContainer'),
  resizeMode: document.getElementById('resizeMode'),
  widthGroup: document.getElementById('widthGroup'),
  heightGroup: document.getElementById('heightGroup'),
  percentGroup: document.getElementById('percentGroup'),
  padOptionsGroup: document.getElementById('padOptionsGroup'),
  noUpscaleGroup: document.getElementById('noUpscaleGroup'),
  targetWidth: document.getElementById('targetWidth'),
  targetHeight: document.getElementById('targetHeight'),
  targetPercent: document.getElementById('targetPercent'),
  percentValue: document.getElementById('percentValue'),
  bgColor: document.getElementById('bgColor'),
  optTransparentBg: document.getElementById('optTransparentBg'),
  padMargin: document.getElementById('padMargin'),
  padMarginValue: document.getElementById('padMarginValue'),
  optNoUpscale: document.getElementById('optNoUpscale'),
  outputFormat: document.getElementById('outputFormat'),
  outputQuality: document.getElementById('outputQuality'),
  qualityValue: document.getElementById('qualityValue'),

  dropzone: document.getElementById('dropzone'),
  btnPickFiles: document.getElementById('btnPickFiles'),
  btnPickFolder: document.getElementById('btnPickFolder'),
  fileInput: document.getElementById('fileInput'),
  folderInput: document.getElementById('folderInput'),
  btnClearImages: document.getElementById('btnClearImages'),
  filterGroup: document.getElementById('filterGroup'),
  cntAll: document.getElementById('cntAll'),
  cntMatched: document.getElementById('cntMatched'),
  cntUnmatched: document.getElementById('cntUnmatched'),
  searchInput: document.getElementById('searchInput'),
  swapSuggestionBanner: document.getElementById('swapSuggestionBanner'),
  swapSuggestionText: document.getElementById('swapSuggestionText'),
  btnQuickSwap: document.getElementById('btnQuickSwap'),
  imageList: document.getElementById('imageList'),

  progressWrap: document.getElementById('progressWrap'),
  progressLabel: document.getElementById('progressLabel'),
  progressPct: document.getElementById('progressPct'),
  progressFill: document.getElementById('progressFill'),
  exportSummary: document.getElementById('exportSummary'),
  btnExportCsv: document.getElementById('btnExportCsv'),
  btnDownloadZip: document.getElementById('btnDownloadZip'),

  previewModal: document.getElementById('previewModal'),
  modalTitle: document.getElementById('modalTitle'),
  previewCanvas: document.getElementById('previewCanvas'),
  modalMeta: document.getElementById('modalMeta'),
  btnCloseModal: document.getElementById('btnCloseModal'),
  btnModalDownload: document.getElementById('btnModalDownload'),
  toastContainer: document.getElementById('toastContainer'),
};

// ============================================================
// TOAST
// ============================================================
function showToast(msg, type = 'info') {
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  el.toastContainer.appendChild(t);
  setTimeout(() => {
    t.style.opacity = '0';
    t.style.transition = 'opacity 0.25s';
    setTimeout(() => t.remove(), 260);
  }, 3200);
}

// ============================================================
// HELPERS FOR CURRENT UI OPTIONS
// ============================================================
function getMatchOptions() {
  return {
    outputFormat: el.outputFormat.value,
    ignoreExt: el.optIgnoreExt.checked,
    partial: el.optPartialMatch.checked,
  };
}

function computeMatch(img) {
  return computeMatchWithRules(img, state.rules, getMatchOptions());
}

function getResizeConfig() {
  return {
    enabled: el.optEnableResize.checked,
    mode: el.resizeMode.value, // fit | pad | cover | stretch | percent
    width: parseInt(el.targetWidth.value, 10) || 0,
    height: parseInt(el.targetHeight.value, 10) || 0,
    percent: parseInt(el.targetPercent.value, 10) || 100,
    bgColor: el.bgColor.value || '#ffffff',
    transparentBg: el.optTransparentBg.checked,
    padMargin: parseInt(el.padMargin.value, 10) || 0,
    noUpscale: el.optNoUpscale.checked,
    format: el.outputFormat.value,
    quality: (parseInt(el.outputQuality.value, 10) || 92) / 100,
  };
}

// ============================================================
// RULES PARSING & SYNC
// ============================================================
function parseRulesFromSideBySide() {
  const { rules, leftLineCount, rightLineCount, incompleteCount } = parseSideBySideText(
    el.fromList.value,
    el.toList.value
  );

  el.leftCount.textContent = `${leftLineCount} linhas`;
  el.rightCount.textContent = `${rightLineCount} linhas`;

  el.combinedList.value = rules.map((r) => `${r.from}\t${r.to}`).join('\n');
  el.combinedCount.textContent = `${rules.length} pares`;

  state.rules = rules;
  updateRulesStats(incompleteCount);
  renderImages();
}

function parseRulesFromCombined() {
  const { rules, invalidCount } = parseCombinedText(el.combinedList.value);

  el.combinedCount.textContent = `${rules.length} pares`;

  el.fromList.value = rules.map((r) => r.from).join('\n');
  el.toList.value = rules.map((r) => r.to).join('\n');
  el.leftCount.textContent = `${rules.length} linhas`;
  el.rightCount.textContent = `${rules.length} linhas`;

  state.rules = rules;
  updateRulesStats(invalidCount);
  renderImages();
}

function updateRulesStats(mismatchCount = 0) {
  const count = state.rules.length;
  const badges = [];

  if (count === 0) {
    badges.push(`<span class="badge badge-gray">Nenhuma regra carregada</span>`);
  } else {
    badges.push(`<span class="badge badge-blue">${count} ${count === 1 ? 'regra pronta' : 'regras prontas'}</span>`);
  }

  if (mismatchCount > 0) {
    badges.push(`<span class="badge badge-amber">${mismatchCount} ${mismatchCount === 1 ? 'linha incompleta' : 'linhas incompletas'}</span>`);
  }

  const dupes = countDuplicateFromKeys(state.rules);
  if (dupes > 0) {
    badges.push(`<span class="badge badge-amber">${dupes} repetido(s)</span>`);
  }

  el.rulesStats.innerHTML = badges.join('');
  updateHeaderSummary();
}

// Smart paste into Left Column: auto-split if user pastes 2-column Excel data
el.fromList.addEventListener('paste', (e) => {
  const pasted = (e.clipboardData || window.clipboardData).getData('text');
  const validPairs = detectTwoColumnPaste(pasted);
  if (!validPairs) return;

  e.preventDefault();
  const existingFrom = el.fromList.value.trim();
  const existingTo = el.toList.value.trim();
  const newFrom = validPairs.map((p) => p.from).join('\n');
  const newTo = validPairs.map((p) => p.to).join('\n');

  if (!existingFrom && !existingTo) {
    el.fromList.value = newFrom;
    el.toList.value = newTo;
  } else {
    el.fromList.value = (existingFrom ? existingFrom + '\n' : '') + newFrom;
    el.toList.value = (existingTo ? existingTo + '\n' : '') + newTo;
  }
  parseRulesFromSideBySide();
  showToast(`${validPairs.length} pares separados automaticamente entre as duas colunas!`, 'success');
});

// Sync scroll between side-by-side textareas
let isSyncingScroll = false;
el.fromList.addEventListener('scroll', () => {
  if (isSyncingScroll) return;
  isSyncingScroll = true;
  el.toList.scrollTop = el.fromList.scrollTop;
  isSyncingScroll = false;
});
el.toList.addEventListener('scroll', () => {
  if (isSyncingScroll) return;
  isSyncingScroll = true;
  el.fromList.scrollTop = el.toList.scrollTop;
  isSyncingScroll = false;
});

function switchInputMode(mode) {
  state.inputMode = mode;
  const isSide = mode === 'sideBySide';
  el.tabSideBySide.classList.toggle('active', isSide);
  el.tabExcelPaste.classList.toggle('active', !isSide);
  el.modeSideBySide.classList.toggle('hidden', !isSide);
  el.modeExcelPaste.classList.toggle('hidden', isSide);
}

el.tabSideBySide.addEventListener('click', () => switchInputMode('sideBySide'));
el.tabExcelPaste.addEventListener('click', () => switchInputMode('excel'));
el.fromList.addEventListener('input', parseRulesFromSideBySide);
el.toList.addEventListener('input', parseRulesFromSideBySide);
el.combinedList.addEventListener('input', parseRulesFromCombined);

function swapColumns() {
  const tmp = el.fromList.value;
  el.fromList.value = el.toList.value;
  el.toList.value = tmp;
  parseRulesFromSideBySide();
  showToast('Colunas invertidas (De ↔ Para).', 'success');
}

el.btnSwapCols.addEventListener('click', swapColumns);
el.btnQuickSwap.addEventListener('click', swapColumns);

el.btnClearList.addEventListener('click', () => {
  el.fromList.value = '';
  el.toList.value = '';
  el.combinedList.value = '';
  parseRulesFromSideBySide();
});

el.btnLoadSample.addEventListener('click', () => {
  el.fromList.value = SAMPLE_RULES.map((s) => s[0]).join('\n');
  el.toList.value = SAMPLE_RULES.map((s) => s[1]).join('\n');
  parseRulesFromSideBySide();
  showToast('Lista de exemplo carregada (20 itens).', 'success');
});

// ============================================================
// FILE UPLOAD HANDLING
// ============================================================
async function addFiles(fileList) {
  const files = Array.from(fileList).filter((f) => {
    if (f.type && f.type.startsWith('image/')) return true;
    return /\.(jpe?g|png|webp|gif|bmp|avif|ico)$/i.test(f.name);
  });

  if (files.length === 0) {
    showToast('Nenhum arquivo de imagem válido encontrado.', 'warning');
    return;
  }

  let added = 0;
  for (const file of files) {
    const url = URL.createObjectURL(file);
    try {
      const imgEl = await loadImageElement(url);
      state.images.push({
        id: nextId++,
        file,
        url,
        name: file.name,
        size: file.size,
        width: imgEl.naturalWidth,
        height: imgEl.naturalHeight,
        customName: null,
      });
      added++;
    } catch {
      URL.revokeObjectURL(url);
    }
  }

  if (added > 0) {
    showToast(`${added} ${added === 1 ? 'imagem adicionada' : 'imagens adicionadas'}!`, 'success');
    renderImages();
  }
}

el.btnPickFiles.addEventListener('click', (e) => {
  e.stopPropagation();
  el.fileInput.click();
});

el.btnPickFolder.addEventListener('click', (e) => {
  e.stopPropagation();
  el.folderInput.click();
});

el.dropzone.addEventListener('click', () => el.fileInput.click());

el.fileInput.addEventListener('change', (e) => {
  if (e.target.files.length) addFiles(e.target.files);
  e.target.value = '';
});

el.folderInput.addEventListener('change', (e) => {
  if (e.target.files.length) addFiles(e.target.files);
  e.target.value = '';
});

el.dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  el.dropzone.classList.add('dragover');
});

el.dropzone.addEventListener('dragleave', () => {
  el.dropzone.classList.remove('dragover');
});

el.dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  el.dropzone.classList.remove('dragover');
  if (e.dataTransfer.files && e.dataTransfer.files.length) {
    addFiles(e.dataTransfer.files);
  }
});

el.btnClearImages.addEventListener('click', () => {
  for (const img of state.images) URL.revokeObjectURL(img.url);
  state.images = [];
  renderImages();
});

// ============================================================
// RESIZE CONTROLS EVENTS
// ============================================================
function updateResizeControlsVisibility() {
  const enabled = el.optEnableResize.checked;
  el.resizeControls.classList.toggle('disabled-section', !enabled);

  const mode = el.resizeMode.value;
  const isPercent = mode === 'percent';
  const isPad = mode === 'pad';
  const supportsNoUpscale = mode === 'fit' || mode === 'pad';

  el.widthGroup.classList.toggle('hidden', isPercent);
  el.heightGroup.classList.toggle('hidden', isPercent);
  el.percentGroup.classList.toggle('hidden', !isPercent);
  el.padOptionsGroup.classList.toggle('hidden', !isPad);
  el.noUpscaleGroup.classList.toggle('hidden', !supportsNoUpscale);

  renderImages();
}

el.optEnableResize.addEventListener('change', updateResizeControlsVisibility);
el.resizeMode.addEventListener('change', () => {
  clearActivePreset();
  updateResizeControlsVisibility();
});

[el.targetWidth, el.targetHeight].forEach((input) => {
  input.addEventListener('input', () => {
    clearActivePreset();
    renderImages();
  });
});

el.targetPercent.addEventListener('input', () => {
  el.percentValue.textContent = `${el.targetPercent.value}%`;
  clearActivePreset();
  renderImages();
});

el.padMargin.addEventListener('input', () => {
  el.padMarginValue.textContent = `${el.padMargin.value}%`;
  renderImages();
});

el.outputQuality.addEventListener('input', () => {
  el.qualityValue.textContent = `${el.outputQuality.value}%`;
});

[
  el.bgColor,
  el.optTransparentBg,
  el.optNoUpscale,
  el.outputFormat,
  el.optIgnoreExt,
  el.optPartialMatch,
  el.optOnlyMatched,
].forEach((ctrl) => {
  ctrl.addEventListener('change', renderImages);
});

function clearActivePreset() {
  el.presetContainer.querySelectorAll('.preset-chip').forEach((c) => c.classList.remove('active'));
}

el.presetContainer.addEventListener('click', (e) => {
  const chip = e.target.closest('.preset-chip');
  if (!chip) return;
  clearActivePreset();
  chip.classList.add('active');

  const mode = chip.dataset.mode;
  el.resizeMode.value = mode;
  if (mode === 'percent') {
    el.targetPercent.value = chip.dataset.scale;
    el.percentValue.textContent = `${chip.dataset.scale}%`;
  } else {
    el.targetWidth.value = chip.dataset.w;
    el.targetHeight.value = chip.dataset.h;
  }
  el.optEnableResize.checked = true;
  updateResizeControlsVisibility();
});

// ============================================================
// FILTER & SEARCH
// ============================================================
el.filterGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('.filter-btn');
  if (!btn) return;
  el.filterGroup.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  state.filter = btn.dataset.filter;
  renderImages();
});

el.searchInput.addEventListener('input', () => {
  state.search = el.searchInput.value.trim().toLowerCase();
  renderImages();
});

// ============================================================
// RENDER IMAGE LIST
// ============================================================
function updateHeaderSummary() {
  el.headerSummary.textContent = `${state.rules.length} regras • ${state.images.length} imagens`;
}

function renderImages() {
  const cfg = getResizeConfig();
  const onlyMatched = el.optOnlyMatched.checked;

  let matchedCount = 0;
  let unmatchedCount = 0;
  let exportableCount = 0;

  const enriched = state.images.map((img) => {
    const match = computeMatch(img);
    const dims = computeTargetDimensions(img.width, img.height, cfg);
    const skipped = onlyMatched && !match.matched;
    if (match.matched) matchedCount++;
    else unmatchedCount++;
    if (!skipped) exportableCount++;
    return { img, match, dims, skipped };
  });

  el.cntAll.textContent = state.images.length;
  el.cntMatched.textContent = matchedCount;
  el.cntUnmatched.textContent = unmatchedCount;
  el.btnClearImages.classList.toggle('hidden', state.images.length === 0);
  el.btnDownloadZip.disabled = exportableCount === 0;
  el.btnExportCsv.disabled = exportableCount === 0;
  updateHeaderSummary();

  // Check if swapping columns would match images when current match count is 0
  if (matchedCount === 0 && state.rules.length > 0 && state.images.length > 0) {
    const swappedMatches = countSwappedMatches(state.images, state.rules, getMatchOptions());
    if (swappedMatches > 0) {
      el.swapSuggestionText.innerHTML = `Nenhuma imagem bateu com a coluna da esquerda, mas <strong>${swappedMatches} ${swappedMatches === 1 ? 'imagem bate' : 'imagens batem'}</strong> com a coluna da direita!`;
      el.swapSuggestionBanner.classList.remove('hidden');
    } else {
      el.swapSuggestionBanner.classList.add('hidden');
    }
  } else {
    el.swapSuggestionBanner.classList.add('hidden');
  }

  if (state.images.length === 0) {
    el.exportSummary.textContent = 'Adicione imagens para habilitar o download.';
    el.imageList.innerHTML = `
      <div class="empty-state">
        Nenhuma imagem carregada ainda.<br />
        Adicione suas fotos acima e cole sua lista <strong>De &rarr; Para</strong> ao lado para ver a prévia instantânea.
      </div>
    `;
    return;
  }

  const resizeDesc = cfg.enabled
    ? cfg.mode === 'percent'
      ? `escala ${cfg.percent}%`
      : `${cfg.width || 'Auto'}×${cfg.height || 'Auto'}px`
    : 'resolução original';

  el.exportSummary.innerHTML = `Pronto para exportar <strong>${exportableCount}</strong> ${exportableCount === 1 ? 'imagem' : 'imagens'} (${matchedCount} renomeada(s) &bull; ${resizeDesc})`;

  const filtered = enriched.filter(({ img, match }) => {
    if (state.filter === 'matched' && !match.matched) return false;
    if (state.filter === 'unmatched' && match.matched) return false;
    if (state.search) {
      const hay = `${img.name} ${match.outputName}`.toLowerCase();
      if (!hay.includes(state.search)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    el.imageList.innerHTML = `<div class="empty-state">Nenhuma imagem corresponde ao filtro atual.</div>`;
    return;
  }

  const frag = document.createDocumentFragment();

  for (const { img, match, dims, skipped } of filtered) {
    const row = document.createElement('div');
    row.className = `img-row${skipped ? ' skipped' : ''}`;
    row.dataset.id = img.id;

    const statusBadge = skipped
      ? `<span class="badge badge-gray">Ignorada</span>`
      : match.manual
        ? `<span class="badge badge-blue">Nome editado</span>`
        : match.matched
          ? `<span class="badge badge-green">Encontrada na lista</span>`
          : `<span class="badge badge-amber">Sem regra (mantém nome)</span>`;

    const dimsChanged = dims.outW !== img.width || dims.outH !== img.height;
    const dimsHtml = dimsChanged
      ? `${img.width}&times;${img.height} &rarr; <strong>${dims.outW}&times;${dims.outH}</strong>`
      : `${img.width}&times;${img.height} (mantida)`;

    row.innerHTML = `
      <div class="thumb-wrap" title="Clique para ver prévia do resultado" data-action="preview">
        <img src="${img.url}" alt="${escapeHtml(img.name)}" loading="lazy" />
      </div>
      <div class="img-info">
        <div class="name-mapping">
          <span class="orig-name" title="${escapeHtml(img.name)}">${escapeHtml(img.name)}</span>
          <span class="arrow-sep">&rarr;</span>
          <input
            type="text"
            class="new-name-input${match.matched ? '' : ' unmatched'}"
            value="${escapeHtml(match.outputName)}"
            title="Clique para editar manualmente o novo nome"
            data-action="rename"
          />
        </div>
        <div class="meta-row">
          ${statusBadge}
          <span class="dim-pill">${dimsHtml}</span>
          <span>&bull; ${formatBytes(img.size)}</span>
        </div>
      </div>
      <div class="row-actions">
        <button type="button" class="btn btn-ghost btn-sm" title="Ver prévia" data-action="preview">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
        </button>
        <button type="button" class="btn btn-ghost btn-sm" title="Baixar esta imagem" data-action="download">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
        </button>
        <button type="button" class="btn btn-danger-ghost btn-sm" title="Remover" data-action="remove">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg>
        </button>
      </div>
    `;

    frag.appendChild(row);
  }

  el.imageList.innerHTML = '';
  el.imageList.appendChild(frag);
}

// Row delegated events
el.imageList.addEventListener('click', async (e) => {
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) return;
  const row = e.target.closest('.img-row');
  if (!row) return;
  const id = Number(row.dataset.id);
  const img = state.images.find((i) => i.id === id);
  if (!img) return;

  const action = actionEl.dataset.action;
  if (action === 'remove') {
    URL.revokeObjectURL(img.url);
    state.images = state.images.filter((i) => i.id !== id);
    renderImages();
  } else if (action === 'preview') {
    openPreviewModal(img);
  } else if (action === 'download') {
    await downloadSingleImage(img);
  }
});

el.imageList.addEventListener('change', (e) => {
  const input = e.target.closest('input[data-action="rename"]');
  if (!input) return;
  const row = e.target.closest('.img-row');
  if (!row) return;
  const id = Number(row.dataset.id);
  const img = state.images.find((i) => i.id === id);
  if (!img) return;
  const val = input.value.trim();
  img.customName = val ? val : null;
  renderImages();
});

// ============================================================
// PREVIEW MODAL
// ============================================================
async function openPreviewModal(img) {
  state.previewItemId = img.id;
  const cfg = getResizeConfig();
  const match = computeMatch(img);
  el.modalTitle.textContent = `${img.name}  →  ${match.outputName}`;
  el.previewModal.classList.add('open');

  try {
    const { dims, mime } = await renderToCanvas(img, el.previewCanvas, cfg);
    el.modalMeta.textContent = `Original: ${img.width}×${img.height}px  •  Saída: ${dims.outW}×${dims.outH}px (${mime.replace('image/', '').toUpperCase()})`;
  } catch {
    el.modalMeta.textContent = 'Erro ao renderizar prévia.';
  }
}

function closePreviewModal() {
  el.previewModal.classList.remove('open');
  state.previewItemId = null;
}

el.btnCloseModal.addEventListener('click', closePreviewModal);
el.previewModal.addEventListener('click', (e) => {
  if (e.target === el.previewModal) closePreviewModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && el.previewModal.classList.contains('open')) {
    closePreviewModal();
  }
});

el.btnModalDownload.addEventListener('click', async () => {
  const img = state.images.find((i) => i.id === state.previewItemId);
  if (img) await downloadSingleImage(img);
});

// ============================================================
// DOWNLOAD HELPERS (SINGLE, ZIP, CSV)
// ============================================================
function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function downloadSingleImage(img) {
  try {
    const cfg = getResizeConfig();
    const match = computeMatch(img);
    const bytes = await processImageToBytes(img, cfg);
    const mime = resolveMimeType(img.file, cfg.format);
    triggerBlobDownload(new Blob([bytes], { type: mime }), match.outputName);
    showToast(`Baixada: ${match.outputName}`, 'success');
  } catch {
    showToast(`Erro ao processar ${img.name}`, 'warning');
  }
}

el.btnDownloadZip.addEventListener('click', async () => {
  const cfg = getResizeConfig();
  const onlyMatched = el.optOnlyMatched.checked;

  const queue = state.images
    .map((img) => ({ img, match: computeMatch(img) }))
    .filter((item) => !onlyMatched || item.match.matched);

  if (queue.length === 0) {
    showToast('Nenhuma imagem para exportar.', 'warning');
    return;
  }

  el.btnDownloadZip.disabled = true;
  el.progressWrap.classList.add('visible');
  el.progressFill.style.width = '0%';
  el.progressPct.textContent = '0%';

  const entries = [];
  const usedNames = new Set();

  try {
    for (let i = 0; i < queue.length; i++) {
      const { img, match } = queue[i];
      el.progressLabel.textContent = `Processando (${i + 1}/${queue.length}): ${match.outputName}`;
      const bytes = await processImageToBytes(img, cfg);
      const finalName = deduplicateName(match.outputName, usedNames);
      entries.push({ name: finalName, data: bytes });

      const pct = Math.round(((i + 1) / queue.length) * 100);
      el.progressFill.style.width = `${pct}%`;
      el.progressPct.textContent = `${pct}%`;

      // Yield to browser UI thread
      await new Promise((r) => setTimeout(r, 0));
    }

    el.progressLabel.textContent = 'Montando arquivo ZIP...';
    const zipBlob = buildZipBlob(entries);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    triggerBlobDownload(zipBlob, `imagens-processadas-${stamp}.zip`);
    showToast(`ZIP gerado com ${entries.length} ${entries.length === 1 ? 'imagem' : 'imagens'}!`, 'success');
  } catch (err) {
    console.error(err);
    showToast('Ocorreu um erro ao gerar o ZIP.', 'warning');
  } finally {
    el.btnDownloadZip.disabled = false;
    setTimeout(() => el.progressWrap.classList.remove('visible'), 1800);
  }
});

el.btnExportCsv.addEventListener('click', () => {
  const cfg = getResizeConfig();
  const onlyMatched = el.optOnlyMatched.checked;

  const items = [];
  for (const img of state.images) {
    const match = computeMatch(img);
    if (onlyMatched && !match.matched) continue;
    const dims = computeTargetDimensions(img.width, img.height, cfg);
    items.push({
      originalName: img.name,
      outputName: match.outputName,
      matched: match.matched,
      origWidth: img.width,
      origHeight: img.height,
      outWidth: dims.outW,
      outHeight: dims.outH,
    });
  }

  const csv = buildCsvReport(items);
  triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'relatorio-renomeacao.csv');
  showToast('Relatório CSV baixado!', 'success');
});

// Init
updateResizeControlsVisibility();
parseRulesFromSideBySide();
