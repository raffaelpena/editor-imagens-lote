import { setupAccount } from './cloud/account.js';
import { removePhotoBackground, makeWhiteBackground } from './core/background-removal.js';
import { requestGeminiPhoto } from './core/gemini-photo.js';
import { setupCatalog } from './catalog/ui.js';
import { setupFichaEcommerce } from './ficha/ui.js';
import { findOfficialPhotoForItem, lookupRetailPhotos, buildGoogleImagesUrl } from './ficha/service.js';
import { stripWholesalePackCounts } from './ficha/query-expander.js';
import { validGtin } from './catalog/model.js';
// Preserves 100% of core batch-editing algorithms in src/core/*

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
import {
  parseSearchQueries,
  searchProductImage,
  fetchAndValidateImage,
  isLowResolution,
  photoQualityNotice,
} from './core/image-fetcher.js';
import { buildZipBlob, deduplicateName } from './core/zip-builder.js';
import { buildCsvReport, formatBytes, escapeHtml } from './core/csv-exporter.js';
import {
  MemoryProjectRepository,
  createDefaultProjectSnapshot,
  formatProjectSummary,
  validateProjectName,
  snapshotsEqual,
} from './core/projects.js';
import { createProjectRepository, estimateStorageUsage } from './storage/idb.js';

// ============================================================
// REPOSITORY & STATE
// ============================================================
// Starts with MemoryProjectRepository until async IndexedDB initialization resolves
let projectRepo = new MemoryProjectRepository();

const state = {
  activeView: 'editor',    // 'editor' | 'projects'
  viewMode: 'list',        // 'list' | 'grid'
  inputMode: 'sideBySide', // 'sideBySide' | 'excel'
  rules: [],
  images: [],              // Session-only loaded images (never persisted automatically)
  filter: 'all',
  search: '',
  previewItemId: null,

  // Project management state
  projects: [],
  activeProjectId: null,
  isDirty: false,
  projectSearch: '',
  projectModalMode: 'create', // 'create' | 'rename'
  projectModalTargetId: null,
  deleteTargetId: null,
};

let nextId = 1;
let zipRunning = false;
let zipFailures = new Map();
const importIssues = document.getElementById('importIssues');
const zipIssues = document.getElementById('zipIssues');
const retryZip = document.getElementById('btnRetryZip');

function displayIssues(panel, issues) {
  panel.hidden = issues.length === 0;
  panel.querySelector('ul').replaceChildren(...issues.map(message => {
    const item = document.createElement('li');
    item.textContent = message;
    return item;
  }));
}
let isHydratingProject = false;
let draftSaveTimer = null;

// ============================================================
// DOM ELEMENTS
// ============================================================
const el = {
  // Navigation & desktop shell
  appSidebar: document.getElementById('appSidebar'),
  sidebarBackdrop: document.getElementById('sidebarBackdrop'),
  btnToggleSidebar: document.getElementById('btnToggleSidebar'),
  navEditor: document.getElementById('navEditor'),
  navProjects: document.getElementById('navProjects'),
  navProjectsCount: document.getElementById('navProjectsCount'),
  btnSidebarNewProject: document.getElementById('btnSidebarNewProject'),
  recentProjectsList: document.getElementById('recentProjectsList'),
  storageModePill: document.getElementById('storageModePill'),
  sessionPersistenceNotice: document.getElementById('sessionPersistenceNotice'),
  persistenceNoticeText: document.getElementById('persistenceNoticeText'),
  activeProjectName: document.getElementById('activeProjectName'),
  btnRenameActiveProject: document.getElementById('btnRenameActiveProject'),
  projectStatusBadge: document.getElementById('projectStatusBadge'),
  btnSaveProject: document.getElementById('btnSaveProject'),
  btnNewProjectTop: document.getElementById('btnNewProjectTop'),
  viewEditor: document.getElementById('viewEditor'),
  viewProjects: document.getElementById('viewProjects'),
  btnViewList: document.getElementById('btnViewList'),
  btnViewGrid: document.getElementById('btnViewGrid'),

  // Projects view & modals
  projectsTotalBadge: document.getElementById('projectsTotalBadge'),
  projectSearchInput: document.getElementById('projectSearchInput'),
  btnNewProjectView: document.getElementById('btnNewProjectView'),
  projectsGrid: document.getElementById('projectsGrid'),
  projectModal: document.getElementById('projectModal'),
  projectModalTitle: document.getElementById('projectModalTitle'),
  projectModalForm: document.getElementById('projectModalForm'),
  projectNameInput: document.getElementById('projectNameInput'),
  projectNameError: document.getElementById('projectNameError'),
  projectCopyCurrentWrap: document.getElementById('projectCopyCurrentWrap'),
  optCopyCurrentConfig: document.getElementById('optCopyCurrentConfig'),
  btnCloseProjectModal: document.getElementById('btnCloseProjectModal'),
  btnCancelProjectModal: document.getElementById('btnCancelProjectModal'),
  btnConfirmProjectModal: document.getElementById('btnConfirmProjectModal'),
  deleteProjectModal: document.getElementById('deleteProjectModal'),
  deleteProjectMessage: document.getElementById('deleteProjectMessage'),
  btnCloseDeleteModal: document.getElementById('btnCloseDeleteModal'),
  btnCancelDeleteProject: document.getElementById('btnCancelDeleteProject'),
  btnConfirmDeleteProject: document.getElementById('btnConfirmDeleteProject'),

  // Existing editor elements (all original IDs preserved)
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
  renameSource: document.getElementById('renameSource'),
  exportScope: document.getElementById('exportScope'),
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
  optAutoTrim: document.getElementById('optAutoTrim'),
  optStripSideBanner: document.getElementById('optStripSideBanner'),
  optEnhanceQuality: document.getElementById('optEnhanceQuality'),
  optAdaptiveEnhance: document.getElementById('optAdaptiveEnhance'),
  optNoUpscale: document.getElementById('optNoUpscale'),
  outputFormat: document.getElementById('outputFormat'),
  outputQuality: document.getElementById('outputQuality'),
  qualityValue: document.getElementById('qualityValue'),

  dropzone: document.getElementById('dropzone'),
  btnPickFiles: document.getElementById('btnPickFiles'),
  btnPickFolder: document.getElementById('btnPickFolder'),
  btnOpenFetchModal: document.getElementById('btnOpenFetchModal'),
  fileInput: document.getElementById('fileInput'),
  folderInput: document.getElementById('folderInput'),
  btnClearImages: document.getElementById('btnClearImages'),
  filterGroup: document.getElementById('filterGroup'),
  cntAll: document.getElementById('cntAll'),
  cntMatched: document.getElementById('cntMatched'),
  cntUnmatched: document.getElementById('cntUnmatched'),
  cntLowRes: document.getElementById('cntLowRes'),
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
  btnModalNextAngle: document.getElementById('btnModalNextAngle'),
  btnModalDownload: document.getElementById('btnModalDownload'),

  fetchImagesModal: document.getElementById('fetchImagesModal'),
  btnCloseFetchModal: document.getElementById('btnCloseFetchModal'),
  btnFillMissingFromRules: document.getElementById('btnFillMissingFromRules'),
  fetchQueriesInput: document.getElementById('fetchQueriesInput'),
  optFetchApplyEcommerce: document.getElementById('optFetchApplyEcommerce'),
  fetchProgressWrap: document.getElementById('fetchProgressWrap'),
  fetchProgressLabel: document.getElementById('fetchProgressLabel'),
  fetchProgressPct: document.getElementById('fetchProgressPct'),
  fetchProgressFill: document.getElementById('fetchProgressFill'),
  fetchResultSummary: document.getElementById('fetchResultSummary'),
  fetchNotFoundList: document.getElementById('fetchNotFoundList'),
  btnStopFetch: document.getElementById('btnStopFetch'),
  btnStartFetch: document.getElementById('btnStartFetch'),

  toastContainer: document.getElementById('toastContainer'),
};

// ============================================================
// TOAST & STORAGE ERROR FEEDBACK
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

function handleStorageError(err, fallbackMsg = 'Erro ao gravar dados localmente.') {
  const msg = err?.message || fallbackMsg;
  showToast(msg, 'warning');
}

// ============================================================
// NAVIGATION & SIDEBAR
// ============================================================
function closeMobileSidebar() {
  el.appSidebar.classList.remove('open');
  el.sidebarBackdrop.classList.add('hidden');
}

function setActiveView(view) {
  state.activeView = view;
  document.getElementById('viewAccount').classList.toggle('hidden', view !== 'account');
  document.getElementById('navAccount').classList.toggle('active', view === 'account');
  const isEditor = view === 'editor';
  el.viewEditor.classList.toggle('hidden', !isEditor);
  el.viewProjects.classList.toggle('hidden', view !== 'projects');
  document.getElementById('viewCatalog').classList.toggle('hidden', view !== 'catalog');
  document.getElementById('navCatalog').classList.toggle('active', view === 'catalog');
  document.getElementById('viewFicha')?.classList.toggle('hidden', view !== 'ficha');
  document.getElementById('navFicha')?.classList.toggle('active', view === 'ficha');
  el.navEditor.classList.toggle('active', isEditor);
  el.navProjects.classList.toggle('active', view === 'projects');
  closeMobileSidebar();
}

el.navEditor.addEventListener('click', () => setActiveView('editor'));
el.navProjects.addEventListener('click', () => setActiveView('projects'));
el.btnToggleSidebar.addEventListener('click', () => {
  const willOpen = !el.appSidebar.classList.contains('open');
  el.appSidebar.classList.toggle('open', willOpen);
  el.sidebarBackdrop.classList.toggle('hidden', !willOpen);
});
el.sidebarBackdrop.addEventListener('click', closeMobileSidebar);

// List / Grid view toggle
function setViewMode(mode) {
  state.viewMode = mode === 'grid' ? 'grid' : 'list';
  const isGrid = state.viewMode === 'grid';
  el.btnViewList.classList.toggle('active', !isGrid);
  el.btnViewGrid.classList.toggle('active', isGrid);
  el.imageList.classList.toggle('view-grid', isGrid);
  onPersistedFieldChanged();
}

el.btnViewList.addEventListener('click', () => setViewMode('list'));
el.btnViewGrid.addEventListener('click', () => setViewMode('grid'));

// ============================================================
// HELPERS FOR CURRENT UI OPTIONS & PROJECT SNAPSHOTS
// ============================================================
function getMatchOptions() {
  return {
    outputFormat: el.outputFormat.value,
    ignoreExt: el.optIgnoreExt.checked,
    partial: el.optPartialMatch.checked,
  };
}

function computeMatch(img) {
  if (el.renameSource?.value === 'none') {
    const res = computeMatchWithRules(img, [], getMatchOptions());
    return { ...res, keepOriginal: true };
  }
  if (catalog.enabled()) return catalog.match(img, el.outputFormat.value, state.images.indexOf(img) + 1);
  return computeMatchWithRules(img, state.rules, getMatchOptions());
}

function getResizeConfig() {
  return {
    enabled: el.optEnableResize.checked,
    mode: el.resizeMode.value,
    width: parseInt(el.targetWidth.value, 10) || 0,
    height: parseInt(el.targetHeight.value, 10) || 0,
    percent: parseInt(el.targetPercent.value, 10) || 100,
    bgColor: el.bgColor.value || '#ffffff',
    transparentBg: el.optTransparentBg.checked,
    padMargin: parseInt(el.padMargin.value, 10) || 0,
    autoTrim: el.optAutoTrim.checked,
    stripSideBanner: el.optStripSideBanner.checked,
    enhanceQuality: el.optEnhanceQuality.checked,
    adaptiveEnhance: el.optAdaptiveEnhance.checked,
    noUpscale: el.optNoUpscale.checked,
    format: el.outputFormat.value,
    quality: (parseInt(el.outputQuality.value, 10) || 95) / 100,
  };
}

/**
 * Captures ONLY the fields actually persisted for a project (rules + settings).
 * Loaded images remain session-only and are intentionally excluded.
 */
function captureCurrentSnapshot() {
  return {
    inputMode: state.inputMode,
    fromText: el.fromList.value,
    toText: el.toList.value,
    matchOptions: {
      ignoreExt: el.optIgnoreExt.checked,
      partialMatch: el.optPartialMatch.checked,
      onlyMatched: el.optOnlyMatched.checked,
    },
    resizeConfig: {
      enabled: el.optEnableResize.checked,
      mode: el.resizeMode.value,
      width: parseInt(el.targetWidth.value, 10) || 0,
      height: parseInt(el.targetHeight.value, 10) || 0,
      percent: parseInt(el.targetPercent.value, 10) || 50,
      bgColor: el.bgColor.value || '#ffffff',
      transparentBg: el.optTransparentBg.checked,
      padMargin: parseInt(el.padMargin.value, 10) || 0,
      autoTrim: el.optAutoTrim.checked,
      stripSideBanner: el.optStripSideBanner.checked,
      enhanceQuality: el.optEnhanceQuality.checked,
      adaptiveEnhance: el.optAdaptiveEnhance.checked,
      noUpscale: el.optNoUpscale.checked,
      format: el.outputFormat.value,
      quality: parseInt(el.outputQuality.value, 10) || 95,
    },
    viewMode: state.viewMode,
  };
}

function applySnapshotToEditor(snapshot) {
  isHydratingProject = true;
  try {
    switchInputMode(snapshot.inputMode || 'sideBySide');
    el.fromList.value = snapshot.fromText || '';
    el.toList.value = snapshot.toText || '';

    const mo = snapshot.matchOptions || {};
    el.optIgnoreExt.checked = mo.ignoreExt ?? true;
    el.optPartialMatch.checked = mo.partialMatch ?? false;
    el.optOnlyMatched.checked = mo.onlyMatched ?? false;
    el.exportScope.value = el.optOnlyMatched.checked ? 'matched' : 'all';

    const rc = snapshot.resizeConfig || {};
    el.optEnableResize.checked = rc.enabled ?? true;
    el.resizeMode.value = rc.mode || 'fit';
    el.targetWidth.value = rc.width ? String(rc.width) : '';
    el.targetHeight.value = rc.height ? String(rc.height) : '';
    el.targetPercent.value = String(rc.percent ?? 50);
    el.percentValue.textContent = `${el.targetPercent.value}%`;
    el.bgColor.value = rc.bgColor || '#ffffff';
    el.optTransparentBg.checked = rc.transparentBg ?? false;
    el.padMargin.value = String(rc.padMargin ?? 0);
    el.padMarginValue.textContent = `${el.padMargin.value}%`;
    el.optAutoTrim.checked = rc.autoTrim ?? true;
    el.optStripSideBanner.checked = rc.stripSideBanner ?? true;
    el.optEnhanceQuality.checked = rc.enhanceQuality ?? true;
    el.optAdaptiveEnhance.checked = rc.adaptiveEnhance ?? false;
    el.optNoUpscale.checked = rc.noUpscale ?? false;
    el.outputFormat.value = rc.format || 'original';
    el.outputQuality.value = String(rc.quality ?? 95);
    el.qualityValue.textContent = `${el.outputQuality.value}%`;

    syncActivePresetFromInputs();
    setViewMode(snapshot.viewMode || 'list');
    updateResizeControlsVisibility();
    parseRulesFromSideBySide();
  } finally {
    isHydratingProject = false;
  }
}

async function persistWorkspaceStateNow() {
  if (draftSaveTimer) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
  }
  try {
    await projectRepo.saveAppState({
      activeProjectId: state.activeProjectId,
      draftSnapshot: captureCurrentSnapshot(),
      isDirty: state.isDirty,
    });
  } catch (err) {
    handleStorageError(err);
  }
}

function scheduleWorkspaceStatePersist() {
  if (draftSaveTimer) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = null;
    persistWorkspaceStateNow();
  }, 120);
}

/**
 * Recomputes dirty status strictly against the saved active project's persisted fields
 * (so session-only image operations never trigger misleading "unsaved changes" warnings).
 */
function onPersistedFieldChanged() {
  if (isHydratingProject) return;
  const currentSnap = captureCurrentSnapshot();
  const active = state.projects.find((p) => p.id === state.activeProjectId) || null;
  state.isDirty = active ? !snapshotsEqual(currentSnap, active) : false;
  updateActiveProjectHeader();
  scheduleWorkspaceStatePersist();
}

// ============================================================
// PROJECT MANAGEMENT UI
// ============================================================
function formatDatePtBr(iso) {
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function updateActiveProjectHeader() {
  const active = state.projects.find((p) => p.id === state.activeProjectId) || null;
  const persistent = projectRepo.isPersistent;

  if (!active) {
    el.activeProjectName.textContent = 'Sessão sem projeto';
    el.btnRenameActiveProject.classList.add('hidden');
    el.projectStatusBadge.className = 'badge badge-gray';
    el.projectStatusBadge.textContent = persistent ? 'Rascunho local (IndexedDB)' : 'Rascunho em memória';
    el.btnSaveProject.textContent = 'Salvar Projeto';
    return;
  }

  el.activeProjectName.textContent = active.name;
  el.btnRenameActiveProject.classList.remove('hidden');
  if (state.isDirty) {
    el.projectStatusBadge.className = 'badge badge-amber';
    el.projectStatusBadge.textContent = 'Alterações não salvas';
  } else {
    el.projectStatusBadge.className = 'badge badge-green';
    el.projectStatusBadge.textContent = persistent ? 'Salvo no navegador' : 'Salvo na sessão';
  }
  el.btnSaveProject.textContent = 'Salvar Alterações';
}

async function updateStorageIndicators(fallbackReason = null) {
  if (!projectRepo.isPersistent) {
    el.storageModePill.textContent = 'Modo temporário (memória)';
    el.storageModePill.classList.remove('local');
    const detail = fallbackReason?.message || 'IndexedDB indisponível neste navegador.';
    el.persistenceNoticeText.innerHTML = `<strong>Armazenamento persistente indisponível:</strong> ${escapeHtml(detail)} Os projetos ficam salvos apenas na sessão atual.`;
    return;
  }

  const usage = await estimateStorageUsage();
  const usageSuffix = usage && usage.quota > 0
    ? ` (${formatBytes(usage.usage)} usados)`
    : '';
  el.storageModePill.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>100% Local • IndexedDB`;
  el.persistenceNoticeText.innerHTML = `<strong>Persistência local ativa (IndexedDB${escapeHtml(usageSuffix)}):</strong> projetos, regras <strong>De &rarr; Para</strong> e configurações de redimensionamento são salvos no navegador e recuperados após recarregar (<code>F5</code>). As imagens carregadas permanecem apenas na sessão atual e não são gravadas automaticamente.`;
}

function renderProjectsUi() {
  const count = state.projects.length;
  el.navProjectsCount.textContent = String(count);
  el.projectsTotalBadge.textContent = `${count} ${count === 1 ? 'projeto' : 'projetos'}`;
  updateActiveProjectHeader();

  if (count === 0) {
    el.recentProjectsList.innerHTML = `<div class="recent-empty">Nenhum projeto salvo ainda.</div>`;
  } else {
    const recent = state.projects.slice(0, 6);
    el.recentProjectsList.innerHTML = recent
      .map((p) => {
        const isActive = p.id === state.activeProjectId;
        return `
          <button type="button" class="recent-item${isActive ? ' active' : ''}" data-recent-open="${escapeHtml(p.id)}" title="${escapeHtml(p.name)}">
            <span class="recent-item-name">${escapeHtml(p.name)}</span>
            <span class="recent-item-meta">${escapeHtml(formatProjectSummary(p))}</span>
          </button>
        `;
      })
      .join('');
  }

  const query = state.projectSearch.trim().toLowerCase();
  const visible = query
    ? state.projects.filter(
        (p) =>
          p.name.toLowerCase().includes(query) ||
          formatProjectSummary(p).toLowerCase().includes(query)
      )
    : state.projects;

  if (visible.length === 0) {
    el.projectsGrid.innerHTML =
      count === 0
        ? `<div class="empty-state">Nenhum projeto salvo ainda.<br />Clique em <strong>+ Novo Projeto</strong> para organizar suas regras e padrões de redimensionamento.</div>`
        : `<div class="empty-state">Nenhum projeto encontrado para "${escapeHtml(state.projectSearch)}".</div>`;
    return;
  }

  el.projectsGrid.innerHTML = visible
    .map((p) => {
      const isActive = p.id === state.activeProjectId;
      return `
        <article class="project-card${isActive ? ' active' : ''}" data-project-id="${escapeHtml(p.id)}">
          <div class="project-card-head">
            <h3 class="project-card-title">${escapeHtml(p.name)}</h3>
            ${isActive ? '<span class="badge badge-blue">Aberto</span>' : ''}
          </div>
          <div class="project-card-summary">${escapeHtml(formatProjectSummary(p))}</div>
          <div class="project-card-date">Atualizado em ${escapeHtml(formatDatePtBr(p.updatedAt))}</div>
          <div class="project-card-actions">
            <button type="button" class="btn btn-primary btn-xs" data-project-action="open">Abrir</button>
            <button type="button" class="btn btn-secondary btn-xs" data-project-action="rename">Renomear</button>
            <button type="button" class="btn btn-secondary btn-xs" data-project-action="duplicate">Duplicar</button>
            <button type="button" class="btn btn-danger-ghost btn-xs" data-project-action="delete" style="margin-left:auto;">Excluir</button>
          </div>
        </article>
      `;
    })
    .join('');
}

async function refreshProjects() {
  try {
    state.projects = await projectRepo.list();
  } catch (err) {
    handleStorageError(err, 'Falha ao carregar lista de projetos.');
  }
  renderProjectsUi();
}

async function openProjectById(id) {
  try {
    const proj = await projectRepo.get(id);
    if (!proj) {
      showToast('Projeto não encontrado.', 'warning');
      return;
    }
    state.activeProjectId = proj.id;
    state.isDirty = false;
    applySnapshotToEditor(proj);
    await persistWorkspaceStateNow();
    setActiveView('editor');
    renderProjectsUi();
    showToast(`Projeto aberto: ${proj.name}`, 'success');
  } catch (err) {
    handleStorageError(err, 'Falha ao abrir projeto.');
  }
}

// Create / Rename modal
function openCreateProjectModal({ defaultCopyCurrent = false } = {}) {
  state.projectModalMode = 'create';
  state.projectModalTargetId = null;
  el.projectModalTitle.textContent = 'Novo Projeto';
  el.btnConfirmProjectModal.textContent = 'Criar Projeto';
  el.projectNameInput.value = `Projeto ${state.projects.length + 1}`;
  el.projectCopyCurrentWrap.classList.remove('hidden');
  el.optCopyCurrentConfig.checked = defaultCopyCurrent;
  el.projectNameError.classList.add('hidden');
  el.projectModal.classList.add('open');
  el.projectNameInput.focus();
  el.projectNameInput.select();
}

function openRenameProjectModal(projectId) {
  const proj = state.projects.find((p) => p.id === projectId);
  if (!proj) return;
  state.projectModalMode = 'rename';
  state.projectModalTargetId = proj.id;
  el.projectModalTitle.textContent = 'Renomear Projeto';
  el.btnConfirmProjectModal.textContent = 'Salvar Nome';
  el.projectNameInput.value = proj.name;
  el.projectCopyCurrentWrap.classList.add('hidden');
  el.projectNameError.classList.add('hidden');
  el.projectModal.classList.add('open');
  el.projectNameInput.focus();
  el.projectNameInput.select();
}

function closeProjectModal() {
  el.projectModal.classList.remove('open');
  state.projectModalTargetId = null;
}

el.projectModalForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const check = validateProjectName(el.projectNameInput.value);
  if (!check.valid) {
    el.projectNameError.textContent = check.error;
    el.projectNameError.classList.remove('hidden');
    return;
  }
  el.projectNameError.classList.add('hidden');

  try {
    if (state.projectModalMode === 'create') {
      const snapshot = el.optCopyCurrentConfig.checked
        ? captureCurrentSnapshot()
        : createDefaultProjectSnapshot();
      const created = await projectRepo.create({ name: check.name, snapshot });
      await refreshProjects();
      state.activeProjectId = created.id;
      state.isDirty = false;
      applySnapshotToEditor(created);
      await persistWorkspaceStateNow();
      closeProjectModal();
      setActiveView('editor');
      renderProjectsUi();
      showToast(`Projeto criado: ${created.name}`, 'success');
    } else if (state.projectModalMode === 'rename' && state.projectModalTargetId) {
      const renamed = await projectRepo.rename(state.projectModalTargetId, check.name);
      await refreshProjects();
      closeProjectModal();
      showToast(`Projeto renomeado para: ${renamed.name}`, 'success');
    }
  } catch (err) {
    el.projectNameError.textContent = err.message || 'Erro ao salvar projeto.';
    el.projectNameError.classList.remove('hidden');
  }
});

el.btnCloseProjectModal.addEventListener('click', closeProjectModal);
el.btnCancelProjectModal.addEventListener('click', closeProjectModal);
el.projectModal.addEventListener('click', (e) => {
  if (e.target === el.projectModal) closeProjectModal();
});

// Delete confirmation modal
function openDeleteProjectModal(projectId) {
  const proj = state.projects.find((p) => p.id === projectId);
  if (!proj) return;
  state.deleteTargetId = proj.id;
  el.deleteProjectMessage.textContent = `Deseja excluir o projeto "${proj.name}"?`;
  el.deleteProjectModal.classList.add('open');
}

function closeDeleteProjectModal() {
  el.deleteProjectModal.classList.remove('open');
  state.deleteTargetId = null;
}

el.btnConfirmDeleteProject.addEventListener('click', async () => {
  if (!state.deleteTargetId) return;
  const target = state.projects.find((p) => p.id === state.deleteTargetId);
  try {
    await projectRepo.remove(state.deleteTargetId);
    if (state.activeProjectId === state.deleteTargetId) {
      state.activeProjectId = null;
      state.isDirty = false;
      await persistWorkspaceStateNow();
    }
    closeDeleteProjectModal();
    await refreshProjects();
    if (target) showToast(`Projeto excluído: ${target.name}`, 'info');
  } catch (err) {
    handleStorageError(err, 'Falha ao excluir projeto.');
  }
});

el.btnCloseDeleteModal.addEventListener('click', closeDeleteProjectModal);
el.btnCancelDeleteProject.addEventListener('click', closeDeleteProjectModal);
el.deleteProjectModal.addEventListener('click', (e) => {
  if (e.target === el.deleteProjectModal) closeDeleteProjectModal();
});

// Save active project (or prompt to create one with current settings)
el.btnSaveProject.addEventListener('click', async () => {
  if (!state.activeProjectId) {
    openCreateProjectModal({ defaultCopyCurrent: true });
    return;
  }
  try {
    const updated = await projectRepo.update(state.activeProjectId, captureCurrentSnapshot());
    state.isDirty = false;
    await persistWorkspaceStateNow();
    await refreshProjects();
    showToast(`Alterações salvas em "${updated.name}".`, 'success');
  } catch (err) {
    handleStorageError(err, 'Falha ao salvar alterações do projeto.');
  }
});

el.btnNewProjectTop.addEventListener('click', () => openCreateProjectModal({ defaultCopyCurrent: false }));
el.btnSidebarNewProject.addEventListener('click', () => openCreateProjectModal({ defaultCopyCurrent: false }));
el.btnNewProjectView.addEventListener('click', () => openCreateProjectModal({ defaultCopyCurrent: false }));
el.btnRenameActiveProject.addEventListener('click', () => {
  if (state.activeProjectId) openRenameProjectModal(state.activeProjectId);
});

el.projectSearchInput.addEventListener('input', () => {
  state.projectSearch = el.projectSearchInput.value;
  renderProjectsUi();
});

el.recentProjectsList.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-recent-open]');
  if (!btn) return;
  openProjectById(btn.dataset.recentOpen);
});

el.projectsGrid.addEventListener('click', async (e) => {
  const actionBtn = e.target.closest('[data-project-action]');
  if (!actionBtn) return;
  const card = e.target.closest('[data-project-id]');
  if (!card) return;
  const id = card.dataset.projectId;
  const action = actionBtn.dataset.projectAction;

  if (action === 'open') {
    await openProjectById(id);
  } else if (action === 'rename') {
    openRenameProjectModal(id);
  } else if (action === 'duplicate') {
    try {
      const copy = await projectRepo.duplicate(id);
      await refreshProjects();
      showToast(`Projeto duplicado: ${copy.name}`, 'success');
    } catch (err) {
      handleStorageError(err, 'Falha ao duplicar projeto.');
    }
  } else if (action === 'delete') {
    openDeleteProjectModal(id);
  }
});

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
  onPersistedFieldChanged();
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
  onPersistedFieldChanged();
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
  onPersistedFieldChanged();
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
// FILE UPLOAD HANDLING (SESSION-ONLY — NEVER AUTO-PERSISTED)
// ============================================================
async function addFiles(fileList, linkedProductId = null, photoInfo = {}) {
  const ignored = [];
  const files = Array.from(fileList).filter((f) => {
    if (f.type && f.type.startsWith('image/')) return true;
    if (/\.(jpe?g|png|webp|gif|bmp|avif|ico)$/i.test(f.name)) return true;
    ignored.push(f.name + ' — formato incompatível');
    return false;
  });

  if (files.length === 0) {
    displayIssues(importIssues, ignored);
    showToast('Nenhum arquivo de imagem válido encontrado.', 'warning');
    return;
  }

  let added = 0;
  let qualityWarnings = 0;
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
        linkedProductId,
        ...photoInfo,
      });
      if (photoQualityNotice(imgEl.naturalWidth, imgEl.naturalHeight)) qualityWarnings++;
      added++;
    } catch {
      URL.revokeObjectURL(url);
      ignored.push(file.name + ' — não foi possível abrir a imagem');
    }
  }
  displayIssues(importIssues, ignored);

  if (added > 0) {
    showToast(`${added} ${added === 1 ? 'imagem adicionada' : 'imagens adicionadas'}${qualityWarnings ? `; ${qualityWarnings} foto(s) pequena(s) para conferir` : ''}.`, qualityWarnings ? 'warning' : 'success');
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

el.btnOpenFetchModal.addEventListener('click', (e) => {
  e.stopPropagation();
  openFetchModal();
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

  onPersistedFieldChanged();
  renderImages();
}

function clearActivePreset() {
  el.presetContainer.querySelectorAll('.preset-chip').forEach((c) => c.classList.remove('active'));
}

function syncActivePresetFromInputs() {
  clearActivePreset();
  const mode = el.resizeMode.value;
  el.presetContainer.querySelectorAll('.preset-chip').forEach((chip) => {
    if (chip.dataset.mode !== mode) return;
    if (chip.dataset.ecommerce === '1') {
      if (
        chip.dataset.w === el.targetWidth.value &&
        chip.dataset.h === el.targetHeight.value &&
        el.optAutoTrim.checked
      ) {
        chip.classList.add('active');
      }
      return;
    }
    if (mode === 'percent' && chip.dataset.scale === el.targetPercent.value) {
      chip.classList.add('active');
    } else if (
      mode !== 'percent' &&
      chip.dataset.w === el.targetWidth.value &&
      chip.dataset.h === el.targetHeight.value
    ) {
      chip.classList.add('active');
    }
  });
}

el.optEnableResize.addEventListener('change', updateResizeControlsVisibility);
el.resizeMode.addEventListener('change', () => {
  clearActivePreset();
  updateResizeControlsVisibility();
});

[el.targetWidth, el.targetHeight].forEach((input) => {
  input.addEventListener('input', () => {
    clearActivePreset();
    onPersistedFieldChanged();
    renderImages();
  });
});

el.targetPercent.addEventListener('input', () => {
  el.percentValue.textContent = `${el.targetPercent.value}%`;
  clearActivePreset();
  onPersistedFieldChanged();
  renderImages();
});

el.padMargin.addEventListener('input', () => {
  el.padMarginValue.textContent = `${el.padMargin.value}%`;
  onPersistedFieldChanged();
  renderImages();
});

el.outputQuality.addEventListener('input', () => {
  el.qualityValue.textContent = `${el.outputQuality.value}%`;
  onPersistedFieldChanged();
});

[
  el.bgColor,
  el.optTransparentBg,
  el.optAutoTrim,
  el.optStripSideBanner,
  el.optEnhanceQuality,
  el.optAdaptiveEnhance,
  el.optNoUpscale,
  el.outputFormat,
  el.optIgnoreExt,
  el.optPartialMatch,
  el.optOnlyMatched,
].forEach((ctrl) => {
  ctrl.addEventListener('change', () => {
    onPersistedFieldChanged();
    renderImages();
  });
});

function applyEcommercePreset() {
  el.optEnableResize.checked = true;
  el.resizeMode.value = 'pad';
  el.targetWidth.value = '1000';
  el.targetHeight.value = '1000';
  el.bgColor.value = '#ffffff';
  el.optTransparentBg.checked = false;
  el.padMargin.value = '6';
  el.padMarginValue.textContent = '6%';
  el.optAutoTrim.checked = true;
  el.optStripSideBanner.checked = true;
  el.optEnhanceQuality.checked = true;
  el.outputFormat.value = 'image/jpeg';
  el.outputQuality.value = '95';
  el.qualityValue.textContent = '95%';
  syncActivePresetFromInputs();
  updateResizeControlsVisibility();
}

el.presetContainer.addEventListener('click', (e) => {
  const chip = e.target.closest('.preset-chip');
  if (!chip) return;
  if (chip.dataset.ecommerce === '1') {
    applyEcommercePreset();
    return;
  }
  clearActivePreset();
  chip.classList.add('active');

  const mode = chip.dataset.mode;
  el.resizeMode.value = mode;
  if (mode === 'percent') {
    el.targetPercent.value = chip.dataset.scale;
    el.percentValue.textContent = `${chip.dataset.scale}%`;
    if (Number(chip.dataset.scale) >= 200) {
      el.optAdaptiveEnhance.checked = true;
      el.optEnhanceQuality.checked = true;
    }
  } else {
    el.targetWidth.value = chip.dataset.w;
    el.targetHeight.value = chip.dataset.h;
  }
  el.optEnableResize.checked = true;
  el.bgColor.value = '#ffffff';
  el.optTransparentBg.checked = false;
  el.optAutoTrim.checked = true;
  el.optStripSideBanner.checked = true;
  if (mode === 'pad' && (parseInt(el.padMargin.value, 10) || 0) === 0) {
    el.padMargin.value = '6';
    el.padMarginValue.textContent = '6%';
  }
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
// RENDER IMAGE LIST / GRID
// ============================================================
function updateHeaderSummary() {
  el.headerSummary.textContent = `${state.rules.length} regras • ${state.images.length} imagens`;
}

el.exportScope.addEventListener('change', () => {
  el.optOnlyMatched.checked = el.exportScope.value === 'matched';
  onPersistedFieldChanged();
  renderImages();
});

function includedInExport(match) {
  if (match.blocked) return false;
  if (el.renameSource?.value === 'none') return true;
  if (el.exportScope.value === 'unmatched') return !match.matched;
  return !(el.exportScope.value === 'matched' || el.optOnlyMatched.checked) || match.matched;
}

function renderImages() {
  const cfg = getResizeConfig();

  let matchedCount = 0;
  let unmatchedCount = 0;
  let lowResCount = 0;
  let exportableCount = 0;

  const enriched = state.images.map((img) => {
    const match = computeMatch(img);
    const dims = computeTargetDimensions(img.width, img.height, cfg);
    const skipped = !includedInExport(match);
    const lowRes = Boolean(photoQualityNotice(img.width, img.height, dims.drawW, dims.drawH));
    if (match.matched) matchedCount++;
    else unmatchedCount++;
    if (lowRes) lowResCount++;
    if (!skipped) exportableCount++;
    return { img, match, dims, skipped, lowRes };
  });

  el.cntAll.textContent = state.images.length;
  el.cntMatched.textContent = matchedCount;
  el.cntUnmatched.textContent = unmatchedCount;
  el.cntLowRes.textContent = lowResCount;
  el.btnClearImages.classList.toggle('hidden', state.images.length === 0);
  document.getElementById('btnBatchRemoveBackground').classList.toggle('hidden', state.images.length === 0);
  el.btnDownloadZip.disabled = zipRunning || exportableCount === 0;
  const loadedIds = new Set(state.images.map(img => img.id));
  for (const id of zipFailures.keys()) {
    if (!loadedIds.has(id)) zipFailures.delete(id);
  }
  displayIssues(zipIssues, [...zipFailures.values()]);
  retryZip.disabled = zipRunning || !enriched.some(({img, skipped}) => !skipped && zipFailures.has(img.id));
  el.btnExportCsv.disabled = exportableCount === 0;
  updateHeaderSummary();

  if (!catalog.enabled() && matchedCount === 0 && state.rules.length > 0 && state.images.length > 0) {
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
        <strong>Nenhuma imagem no lote</strong>
        <p>Selecione imagens ou uma pasta para começar.</p>
      </div>
    `;
    return;
  }

  const resizeDesc = cfg.enabled
    ? cfg.mode === 'percent'
      ? `escala ${cfg.percent}%`
      : `${cfg.width || 'Auto'}×${cfg.height || 'Auto'}px`
    : 'resolução original';

  el.exportSummary.innerHTML = `Pronto para exportar <strong>${exportableCount}</strong> ${exportableCount === 1 ? 'imagem' : 'imagens'} (${enriched.filter(({match, skipped}) => match.matched && !skipped).length} renomeada(s) &bull; ${resizeDesc})`;

  const blocked = enriched.filter(item => item.match.blocked).length;
  if (blocked) el.exportSummary.append(' • ' + blocked + ' bloqueada(s) fora do ZIP e CSV.');
  const noMatch = enriched.filter(({match}) => !match.blocked && !match.matched && !match.keepOriginal).length;
  if (noMatch) el.exportSummary.append(' • ' + noMatch + ' sem correspondência' +
    (includedInExport({matched: false}) ? ' incluída(s) com o nome original ou manual.' : ' fora do ZIP e CSV.'));
  if (exportableCount === 0 && state.images.length > 0 && el.exportScope.value === 'matched') {
    const quickBtn = document.createElement('button');
    quickBtn.type = 'button';
    quickBtn.className = 'btn btn-secondary btn-xs';
    quickBtn.style.marginLeft = '8px';
    quickBtn.textContent = 'Baixar todas sem renomear';
    quickBtn.addEventListener('click', () => {
      el.exportScope.value = 'all';
      el.optOnlyMatched.checked = false;
      onPersistedFieldChanged();
      renderImages();
    });
    el.exportSummary.append(quickBtn);
  }
  const filtered = enriched.filter(({ img, match, lowRes }) => {
    if (state.filter === 'matched' && !match.matched) return false;
    if (state.filter === 'unmatched' && match.matched) return false;
    if (state.filter === 'lowres' && !lowRes) return false;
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

  for (const { img, match, dims, skipped, lowRes } of filtered) {
    const row = document.createElement('div');
    row.className = `img-row${skipped ? ' skipped' : ''}`;
    row.dataset.id = img.id;

    const statusBadge = match.blocked
      ? `<span class="catalog-error">${escapeHtml(match.blocked)}</span>`
      : match.selected
      ? `<span class="badge badge-green">${escapeHtml(match.selected.name)}</span>`
      : skipped
      ? `<span class="badge badge-gray">Ignorada</span>`
      : match.manual
        ? `<span class="badge badge-blue">Nome editado</span>`
        : match.keepOriginal
          ? `<span class="badge badge-green">Mantém nome original</span>`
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
            ${catalog.enabled() ? 'readonly title="Nome definido pelo catálogo"' : ''}
            data-action="rename"
          />
        </div>
        <div class="meta-row">
          ${statusBadge}
          ${img.backgroundReview ? '<span class="badge badge-amber" title="Confira bordas, rótulo e variante após a remoção do fundo">Conferir recorte IA</span>' : ''}
          ${img.aiReview ? '<span class="badge badge-amber" title="Confira texto, cores, peso e variante da imagem gerada">Conferir imagem Gemini</span>' : ''}
          ${lowRes ? `<span class="badge badge-amber" title="${escapeHtml(photoQualityNotice(img.width, img.height, dims.drawW, dims.drawH))}">Conferir qualidade</span>` : ''}
          ${match.candidates?.length > 1 ? `<select class="catalog-picker" aria-label="Escolher produto">
            <option value="">Escolher produto</option>
            ${match.candidates.map(p => `<option value="${p.id}" ${p.id === img.productId ? 'selected' : ''}>${escapeHtml(p.name + ' · ' + p.supplier + ' · ' + p.gtin)}</option>`).join('')}
          </select>` : ''}
          ${match.candidates?.length === 0 ? '<button class="btn btn-secondary btn-xs" data-action="register">+ Cadastrar no catálogo</button>' : ''}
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

el.imageList.addEventListener('click', async (e) => {
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) return;
  const row = e.target.closest('.img-row');
  if (!row) return;
  const id = Number(row.dataset.id);
  const img = state.images.find((i) => i.id === id);
  if (!img) return;

  const action = actionEl.dataset.action;
  if (action === 'register') {
    catalog.quick(img);
  } else if (action === 'remove') {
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
  if (e.target.matches('.catalog-picker')) {
    const img = state.images.find(i => i.id === Number(e.target.closest('.img-row').dataset.id));
    img.productId = e.target.value;
    renderImages();
    return;
  }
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
// PREVIEW MODAL & GLOBAL ESCAPE HANDLER
// ============================================================
function photoExportConfig(img, match, cfg) {
  if (!img.photoReplaced || cfg.format !== 'original') return cfg;
  const extension = match.outputName.split('.').pop().toLowerCase();
  const format = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[extension];
  return format && format !== img.file.type ? { ...cfg, format } : cfg;
}

let previewRender = 0;
let compareOriginalUrl = null;
function resetComparison() {
  document.querySelector('#previewModal .modal-body').classList.remove('comparing');
  document.getElementById('originalCompare').classList.add('hidden');
  const button = document.getElementById('btnComparePreview');
  button.setAttribute('aria-pressed', 'false');
  button.textContent = 'Comparar original';
  if (compareOriginalUrl) URL.revokeObjectURL(compareOriginalUrl);
  compareOriginalUrl = null;
}
document.getElementById('btnComparePreview').addEventListener('click', () => {
  const img = currentPhoto();
  if (!img) return;
  const button = document.getElementById('btnComparePreview');
  const showing = button.getAttribute('aria-pressed') === 'true';
  if (showing) return resetComparison();
  compareOriginalUrl = img.backgroundOriginal ? URL.createObjectURL(img.backgroundOriginal.file) : null;
  document.getElementById('originalCompareImage').src = compareOriginalUrl || img.url;
  document.getElementById('originalCompare').classList.remove('hidden');
  document.querySelector('#previewModal .modal-body').classList.add('comparing');
  button.setAttribute('aria-pressed', 'true');
  button.textContent = 'Ocultar comparação';
});
async function openPreviewModal(img) {
  resetComparison();
  clearPhotoDraft();
  const revision = ++previewRender;
  state.previewItemId = img.id;
  const match = computeMatch(img);
  const cfg = photoExportConfig(img, match, getResizeConfig());
  el.modalTitle.textContent = `${img.name}  →  ${match.outputName}`;
  el.previewModal.classList.add('open');

  if (Array.isArray(img.candidates) && img.candidates.length > 1) {
    const idx = (img.candidateIndex ?? 0) + 1;
    el.btnModalNextAngle.textContent = `Trocar ângulo (${idx}/${img.candidates.length})`;
    el.btnModalNextAngle.classList.remove('hidden');
  } else {
    el.btnModalNextAngle.classList.add('hidden');
  }

  try {
    const canvas = document.createElement('canvas');
    const { dims, mime, crop, darkRemoved } = await renderToCanvas(img, canvas, cfg);
    if (revision !== previewRender) return;
    el.previewCanvas.width = canvas.width;
    el.previewCanvas.height = canvas.height;
    el.previewCanvas.getContext('2d').drawImage(canvas, 0, 0);
    photoButton('btnPhotoReset').classList.toggle('hidden', !img.photoEdit);
    photoButton('btnPhotoRestoreOriginal').classList.toggle('hidden', !img.backgroundOriginal);
    if (img.photoEdit?.removeDark && !darkRemoved) {
      photoButton('photoEditStatus').textContent = 'Fundo irregular ou encostado na embalagem. Recorte ou busque outra foto.';
    }
    const notes = [];
    if (crop?.bannerStripped) notes.push('faixa lateral removida');
    if (crop?.trimmed) notes.push('bordas ajustadas');
    if (darkRemoved) notes.push('fundo escuro removido');
    if (img.photoEdit?.crop) notes.push('recorte aplicado');
    if (img.source) notes.push(`fonte: ${img.source}`);
    const extra = notes.length ? `  •  ${notes.join(', ')}` : '';
    const warning = photoQualityNotice(img.width, img.height, dims.drawW, dims.drawH);
    const qualityNote = warning ? `  •  ${warning}` : '';
    el.modalMeta.textContent = `Original: ${img.width}×${img.height}px  •  Saída: ${dims.outW}×${dims.outH}px (${mime.replace('image/', '').toUpperCase()})${extra}${qualityNote}`;
  } catch {
    if (revision === previewRender) el.modalMeta.textContent = 'Erro ao renderizar prévia.';
  }
}

const photoButton = id => document.getElementById(id);
let photoDraft;
const currentPhoto = () => state.images.find(img => img.id === state.previewItemId);

function clearPhotoDraft() {
  if (photoDraft?.url) URL.revokeObjectURL(photoDraft.url);
  photoDraft = null;
  for (const id of ['photoCropStage', 'photoCropControls', 'photoReplacementPreview', 'photoSearchForm', 'btnPhotoUseCandidate', 'btnPhotoUseAi', 'btnPhotoCancelAi']) {
    photoButton(id).classList.add('hidden');
  }
  el.previewCanvas.classList.remove('hidden');
  el.btnModalDownload.disabled = false;
  photoButton('btnPhotoFind').disabled = false;
  photoButton('photoEditStatus').textContent = '';
}

photoButton('btnPhotoCrop').addEventListener('click', () => {
  const img = currentPhoto();
  if (!img) return;
  clearPhotoDraft();
  photoDraft = { img, mode: 'crop' };
  photoButton('photoCropImage').src = img.url;
  photoButton('photoCropSelection').hidden = true;
  photoButton('btnPhotoApplyCrop').disabled = true;
  photoButton('photoCropStage').classList.remove('hidden');
  photoButton('photoCropControls').classList.remove('hidden');
  el.previewCanvas.classList.add('hidden');
  el.btnModalDownload.disabled = true;
});

const cropStage = photoButton('photoCropStage');
function cropPoint(event) {
  const rect = photoButton('photoCropImage').getBoundingClientRect();
  const clamp = value => Math.max(0, Math.min(1, value));
  return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
}
cropStage.addEventListener('pointerdown', event => {
  if (photoDraft?.mode !== 'crop' || !event.isPrimary || event.button !== 0) return;
  photoDraft.start = cropPoint(event);
  photoDraft.pointerId = event.pointerId;
  cropStage.setPointerCapture(event.pointerId);
});
function updateCrop(event) {
  if (photoDraft?.mode !== 'crop' || photoDraft.pointerId !== event.pointerId) return;
  const end = cropPoint(event);
  const start = photoDraft.start;
  const rect = {
    x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y),
  };
  photoDraft.crop = rect;
  const box = photoButton('photoCropSelection');
  box.hidden = false;
  Object.assign(box.style, { left: rect.x * 100 + '%', top: rect.y * 100 + '%',
    width: rect.width * 100 + '%', height: rect.height * 100 + '%' });
  photoButton('btnPhotoApplyCrop').disabled = rect.width < 0.03 || rect.height < 0.03;
}
cropStage.addEventListener('pointermove', updateCrop);
cropStage.addEventListener('pointerup', event => {
  updateCrop(event);
  if (photoDraft?.pointerId === event.pointerId) delete photoDraft.pointerId;
});
cropStage.addEventListener('pointercancel', event => {
  if (photoDraft?.pointerId === event.pointerId) delete photoDraft.pointerId;
});
photoButton('btnPhotoApplyCrop').addEventListener('click', () => {
  if (photoDraft?.mode !== 'crop' || photoButton('btnPhotoApplyCrop').disabled) return;
  const { img, crop } = photoDraft;
  img.photoEdit = { ...img.photoEdit, crop };
  openPreviewModal(img);
});
photoButton('btnPhotoCancelCrop').addEventListener('click', clearPhotoDraft);
photoButton('btnPhotoDark').addEventListener('click', () => {
  const img = currentPhoto();
  if (!img) return;
  img.photoEdit = { ...img.photoEdit, removeDark: true };
  openPreviewModal(img);
});
photoButton('btnPhotoRemoveBackground').addEventListener('click', async () => {
  const img = currentPhoto();
  if (!img) return;
  const button = photoButton('btnPhotoRemoveBackground');
  const status = photoButton('photoEditStatus');
  button.disabled = true;
  status.textContent = 'Baixando modelo e removendo fundo no navegador…';
  try {
    const cutout = await removePhotoBackground(img.file, { progress: (key, current, total) => {
      if (currentPhoto() === img && total) status.textContent = `Preparando remoção de fundo: ${Math.round(current / total * 100)}%`;
    } });
    const file = await makeWhiteBackground(cutout, img.file);
    if (currentPhoto() !== img) return;
    const original = img.backgroundOriginal || { file: img.file, source: img.source, originalPhotoUrl: img.originalPhotoUrl };
    await replacePreviewPhoto(img, file, { backgroundOriginal: original, backgroundReview: true, source: img.source });
    if (currentPhoto() === img) photoButton('photoEditStatus').textContent = 'Fundo removido e substituído por branco. Confira as bordas e o rótulo antes de exportar.';
  } catch (error) {
    if (currentPhoto() === img) status.textContent = `Não foi possível remover o fundo: ${error.message}. A imagem original foi mantida.`;
  } finally {
    button.disabled = false;
  }
});
photoButton('btnPhotoRestoreOriginal').addEventListener('click', async () => {
  const img = currentPhoto();
  if (!img?.backgroundOriginal) return;
  const original = img.backgroundOriginal;
  await replacePreviewPhoto(img, original.file, { source: original.source, originalPhotoUrl: original.originalPhotoUrl, backgroundOriginal: undefined, backgroundReview: false, aiReview: false });
});

photoButton('btnPhotoAnalyzeGemini').addEventListener('click', async () => {
  const img = currentPhoto();
  if (!img) return;
  const button = photoButton('btnPhotoAnalyzeGemini');
  const status = photoButton('photoEditStatus');
  button.disabled = true;
  status.textContent = 'Avaliando foto com Gemini…';
  try {
    const result = await requestGeminiPhoto(img.file, 'analyze-photo', account?.getAccessToken?.());
    if (currentPhoto() !== img) return;
    status.textContent = `Gemini: ${result.quality || 'conferir'} · ${(result.issues || []).join('; ') || result.recommendation || 'Confira o rótulo.'}`;
  } catch (error) {
    if (currentPhoto() === img) status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

photoButton('btnPhotoImproveGemini').addEventListener('click', async () => {
  const img = currentPhoto();
  if (!img) return;
  clearPhotoDraft();
  const draft = { img, mode: 'gemini' };
  photoDraft = draft;
  const button = photoButton('btnPhotoImproveGemini');
  const status = photoButton('photoEditStatus');
  button.disabled = true;
  status.textContent = 'Gemini está preparando uma versão melhorada…';
  try {
    const file = await requestGeminiPhoto(img.file, 'improve-photo', account?.getAccessToken?.());
    if (photoDraft !== draft || currentPhoto() !== img) return;
    draft.file = file;
    draft.url = URL.createObjectURL(file);
    const preview = photoButton('photoReplacementPreview');
    preview.src = draft.url;
    preview.classList.remove('hidden');
    el.previewCanvas.classList.add('hidden');
    el.btnModalDownload.disabled = true;
    photoButton('btnPhotoUseAi').classList.remove('hidden');
    photoButton('btnPhotoCancelAi').classList.remove('hidden');
    status.textContent = 'Versão do Gemini para conferir: verifique texto, cor, peso e variante antes de usar.';
  } catch (error) {
    if (photoDraft === draft) status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
photoButton('btnPhotoCancelAi').addEventListener('click', clearPhotoDraft);
photoButton('btnPhotoUseAi').addEventListener('click', async () => {
  const draft = photoDraft;
  if (draft?.mode !== 'gemini' || !draft.file) return;
  const original = draft.img.backgroundOriginal || { file: draft.img.file, source: draft.img.source, originalPhotoUrl: draft.img.originalPhotoUrl };
  await replacePreviewPhoto(draft.img, draft.file, { backgroundOriginal: original, aiReview: true, source: draft.img.source });
});

photoButton('btnBatchRemoveBackground').addEventListener('click', async () => {
  const images = [...state.images];
  if (!images.length || !window.confirm(`Remover o fundo de ${images.length} imagem(ns) e colocar branco? Revise cada recorte antes de exportar.`)) return;
  const button = photoButton('btnBatchRemoveBackground');
  const status = photoButton('batchBackgroundStatus');
  button.disabled = true;
  let done = 0;
  let failed = 0;
  try {
    for (const [index, img] of images.entries()) {
      status.textContent = `Removendo fundo ${index + 1}/${images.length}…`;
      try {
        const cutout = await removePhotoBackground(img.file);
        const file = await makeWhiteBackground(cutout, img.file);
        if (!state.images.includes(img)) continue;
        const url = URL.createObjectURL(file);
        try {
          const decoded = await loadImageElement(url);
          img.backgroundOriginal ||= { file: img.file, source: img.source, originalPhotoUrl: img.originalPhotoUrl };
          URL.revokeObjectURL(img.url);
          Object.assign(img, { file, url, size: file.size, width: decoded.naturalWidth, height: decoded.naturalHeight,
            photoEdit: undefined, photoReplaced: true, backgroundReview: true });
          done++;
          renderImages();
        } catch (error) {
          URL.revokeObjectURL(url);
          throw error;
        }
      } catch {
        failed++;
      }
    }
    status.textContent = `${done} fundo(s) removido(s); ${failed} falha(s). Confira os recortes antes de exportar.`;
  } finally {
    button.disabled = false;
  }
});
photoButton('btnPhotoReset').addEventListener('click', () => {
  const img = currentPhoto();
  if (!img) return;
  delete img.photoEdit;
  openPreviewModal(img);
});

function photoSearchValue(img) {
  const linked = img.productId || img.linkedProductId;
  const product = catalog.listProducts().find(row => row.id === linked);
  const match = computeMatch(img);
  const gtin = img.photoGtin || product?.gtin ||
    [img.name.replace(/\.[^.]+$/, ''), match.matchedRule?.from].find(value => validGtin(value || ''));
  const title = stripWholesalePackCounts(img.photoProductName || product?.name || '');
  return [gtin, title].filter(Boolean).join(' | ');
}

photoButton('btnPhotoSearch').addEventListener('click', () => {
  const img = currentPhoto();
  if (!img) return;
  clearPhotoDraft();
  photoDraft = { img, mode: 'search' };
  const input = photoButton('photoSearchQuery');
  input.value = photoSearchValue(img);
  photoButton('photoSearchForm').classList.remove('hidden');
  input.focus();
});
photoButton('btnPhotoCancelSearch').addEventListener('click', clearPhotoDraft);
photoButton('photoSearchForm').addEventListener('submit', async event => {
  event.preventDefault();
  const draft = photoDraft;
  if (draft?.mode !== 'search') return;
  const query = parseSearchQueries(photoButton('photoSearchQuery').value)[0];
  if (!query?.ean && !query?.productName) return;
  const button = photoButton('btnPhotoFind');
  const status = photoButton('photoEditStatus');
  if (draft.url) URL.revokeObjectURL(draft.url);
  draft.url = null;
  draft.candidate = null;
  photoButton('photoReplacementPreview').classList.add('hidden');
  photoButton('btnPhotoUseCandidate').classList.add('hidden');
  el.previewCanvas.classList.remove('hidden');
  el.btnModalDownload.disabled = false;
  button.disabled = true;
  status.textContent = 'Consultando fontes…';
  try {
    const result = await findOfficialPhotoForItem({
      gtin: query.ean, erpDescription: query.productName, codSig: draft.img.name.replace(/\.[^.]+$/, ''),
    }, {
      accessToken: account?.getAccessToken?.(),
      rejectLogos: true,
      excludePhotoUrl: draft.img.originalPhotoUrl,
    });
    if (draft !== photoDraft) return;
    if (!result.file) {
      const detail = result.photoCompatDetails?.[0];
      status.textContent = result.photoStatus === 'lookup_failed'
        ? 'A busca ficou incompleta. Você ainda pode trocar o arquivo.'
        : detail
          ? `${detail}. Você ainda pode trocar o arquivo.`
          : 'Nenhuma outra foto adequada encontrada. Você ainda pode trocar o arquivo.';
      return;
    }
    draft.candidate = result;
    draft.query = query;
    draft.url = URL.createObjectURL(result.file);
    const preview = photoButton('photoReplacementPreview');
    preview.src = draft.url;
    preview.classList.remove('hidden');
    el.previewCanvas.classList.add('hidden');
    el.btnModalDownload.disabled = true;
    photoButton('btnPhotoUseCandidate').classList.remove('hidden');
    status.textContent = [result.photoCompatLabel, result.photoSource, result.photoTitle,
      photoQualityNotice(result.photoWidth, result.photoHeight)].filter(Boolean).join(' · ');
  } catch {
    if (draft === photoDraft) status.textContent = 'Falha na busca. Você ainda pode trocar o arquivo.';
  } finally {
    if (draft === photoDraft) button.disabled = false;
  }
});

async function replacePreviewPhoto(img, file, info = {}) {
  const revision = previewRender;
  const sourceUrl = URL.createObjectURL(file);
  try {
    const decoded = await loadImageElement(sourceUrl);
    if (currentPhoto() !== img || revision !== previewRender) {
      URL.revokeObjectURL(sourceUrl);
      return;
    }
    URL.revokeObjectURL(img.url);
    Object.assign(img, { photoEdit: undefined, photoReplaced: true }, info, { file, url: sourceUrl, size: file.size, width: decoded.naturalWidth, height: decoded.naturalHeight });
    img.candidates = [];
    img.candidateIndex = 0;
    renderImages();
    await openPreviewModal(img);
  } catch {
    URL.revokeObjectURL(sourceUrl);
    showToast('Não foi possível abrir a foto. A imagem atual foi mantida.', 'warning');
  }
}
photoButton('btnPhotoUseCandidate').addEventListener('click', () => {
  const draft = photoDraft;
  if (!draft?.candidate) return;
  const { candidate, query, img } = draft;
  replacePreviewPhoto(img, candidate.file, {
    originalPhotoUrl: candidate.photoUrl, source: candidate.photoSource,
    photoEdit: candidate.photoDarkBackground ? { removeDark: true } : undefined,
    photoGtin: query.ean || img.photoGtin, photoProductName: query.productName || candidate.photoTitle,
  });
});
photoButton('photoReplacementFile').addEventListener('change', event => {
  const img = currentPhoto();
  const file = event.target.files[0];
  event.target.value = '';
  if (img && file) replacePreviewPhoto(img, file, { originalPhotoUrl: '', source: 'Arquivo local' });
});

el.btnModalNextAngle.addEventListener('click', async () => {
  const img = state.images.find((i) => i.id === state.previewItemId);
  if (!img || !Array.isArray(img.candidates) || img.candidates.length <= 1) return;

  el.btnModalNextAngle.disabled = true;
  el.btnModalNextAngle.textContent = 'Carregando foto...';
  try {
    const total = img.candidates.length;
    for (let step = 1; step <= total; step++) {
      const nextIdx = ((img.candidateIndex ?? 0) + step) % total;
      const res = await fetchAndValidateImage(img.candidates[nextIdx]);
      if (res.ok) {
        const newFile = new File([res.blob], img.name, { type: res.blob.type || 'image/jpeg' });
        URL.revokeObjectURL(img.url);
        img.file = newFile;
        img.photoReplaced = true;
        img.size = newFile.size;
        img.url = URL.createObjectURL(newFile);
        img.width = res.width || img.width;
        img.height = res.height || img.height;
        img.candidateIndex = nextIdx;
        img.originalPhotoUrl = img.candidates[nextIdx];
        img.photoEdit = res.darkBackground ? { removeDark: true } : undefined;
        renderImages();
        await openPreviewModal(img);
        showToast(`Ângulo ${nextIdx + 1}/${total} carregado!`, 'info');
        break;
      }
    }
  } catch {
    showToast('Não foi possível carregar outro ângulo.', 'warning');
  } finally {
    el.btnModalNextAngle.disabled = false;
  }
});

// ============================================================
// FETCH PRODUCT IMAGES MODAL (EAN / PRODUCT NAME)
// ============================================================
let isFetchingBatch = false;
let cancelFetchRequested = false;

function openFetchModal() {
  el.fetchImagesModal.classList.add('open');
  el.fetchQueriesInput.focus();
}

function closeFetchModal() {
  if (isFetchingBatch) {
    cancelFetchRequested = true;
  }
  el.fetchImagesModal.classList.remove('open');
}

function fillMissingFromRules() {
  if (!state.rules.length) {
    showToast('Adicione primeiro uma lista De → Para para preencher os faltantes.', 'warning');
    return;
  }
  const matchedFromKeys = new Set();
  for (const img of state.images) {
    const m = computeMatch(img);
    if (m.matched && m.matchedRule?.from) {
      matchedFromKeys.add(m.matchedRule.from.toLowerCase());
    }
  }
  const missing = state.rules.filter((r) => !matchedFromKeys.has(r.from.toLowerCase()));
  if (!missing.length) {
    showToast('Todos os itens da lista De → Para já possuem imagem carregada!', 'success');
    return;
  }
  el.fetchQueriesInput.value = missing.map((r) => `${r.from}\t${r.to}`).join('\n');
  showToast(`${missing.length} ${missing.length === 1 ? 'item faltante preenchido' : 'itens faltantes preenchidos'}.`, 'info');
}

async function startBatchFetch() {
  if (isFetchingBatch) return;
  const queries = parseSearchQueries(el.fetchQueriesInput.value);
  if (!queries.length) {
    showToast('Cole ao menos um EAN ou nome de produto para buscar.', 'warning');
    return;
  }

  if (el.optFetchApplyEcommerce.checked) {
    applyEcommercePreset();
  }

  isFetchingBatch = true;
  cancelFetchRequested = false;
  el.btnStartFetch.disabled = true;
  el.btnStopFetch.textContent = 'Parar busca';
  el.fetchProgressWrap.classList.add('visible');
  el.fetchProgressFill.style.width = '0%';
  el.fetchProgressPct.textContent = '0%';
  el.fetchResultSummary.classList.add('hidden');
  el.fetchNotFoundList.classList.add('hidden');
  el.fetchNotFoundList.innerHTML = '';

  let foundCount = 0;
  let lowResFoundCount = 0;
  let placeholderRejectedCount = 0;
  const notFound = [];

  try {
    for (let i = 0; i < queries.length; i++) {
      if (cancelFetchRequested) break;
      const q = queries[i];
      const label = q.targetName || q.ean || q.productName;
      el.fetchProgressLabel.textContent = `Buscando (${i + 1}/${queries.length}): ${label}`;

      const res = await findOfficialPhotoForItem(
        {
          codSig: q.targetName || '',
          gtin: q.ean || '',
          erpDescription: q.productName || '',
        },
        {
          accessToken: account?.getAccessToken?.(),
          rejectLogos: true,
        }
      );
      if (res.photoCompatDetails?.some((d) => /placeholder/i.test(d))) {
        placeholderRejectedCount++;
      }

      if (res.found && res.file) {
        const hasRuleForEan =
          q.ean && state.rules.some((r) => r.from.toLowerCase() === q.ean.toLowerCase());
        const fileBase = hasRuleForEan ? q.ean : q.targetName || q.ean || res.file.name.replace(/\.[^.]+$/, '');
        const ext = res.file.type === 'image/png' ? '.png' : res.file.type === 'image/webp' ? '.webp' : '.jpg';
        const finalFileName = `${fileBase}${ext}`;
        const file = res.file.name === finalFileName ? res.file : new File([res.file], finalFileName, { type: res.file.type || 'image/jpeg' });
        const url = URL.createObjectURL(file);

        let w = res.photoWidth;
        let h = res.photoHeight;
        if (!w || !h) {
          try {
            const loaded = await loadImageElement(url);
            w = loaded.naturalWidth;
            h = loaded.naturalHeight;
          } catch {
            w = 0;
            h = 0;
          }
        }

        state.images.push({
          id: nextId++,
          file,
          name: file.name,
          size: file.size,
          url,
          width: w,
          height: h,
          customName: null,
          source: res.photoSource,
          originalPhotoUrl: res.photoUrl,
          photoEdit: res.photoDarkBackground ? { removeDark: true } : undefined,
          photoGtin: q.ean,
          photoProductName: q.productName || res.photoTitle,
          candidates: res.photoCandidates,
          candidateIndex: res.photoCandidateIndex ?? 0,
        });
        if (photoQualityNotice(w, h)) lowResFoundCount++;
        foundCount++;
        renderImages();
      } else {
        notFound.push({ query: q, reason: res.photoCompatDetails?.[0] || res.photoCompatLabel || 'Sem foto' });
      }

      const pct = Math.round(((i + 1) / queries.length) * 100);
      el.fetchProgressFill.style.width = `${pct}%`;
      el.fetchProgressPct.textContent = `${pct}%`;
    }

    el.fetchResultSummary.innerHTML = `
      <span class="badge badge-green">${foundCount} encontrada(s)</span>
      ${lowResFoundCount > 0 ? `<span class="badge badge-amber">${lowResFoundCount} foto(s) para conferir qualidade</span>` : ''}
      ${placeholderRejectedCount > 0 ? `<span class="badge badge-blue">${placeholderRejectedCount} placeholder(s) ignorado(s)</span>` : ''}
      ${notFound.length > 0 ? `<span class="badge badge-amber">${notFound.length} não encontrada(s)</span>` : ''}
      ${cancelFetchRequested ? `<span class="badge badge-gray">Busca interrompida</span>` : ''}
    `;
    el.fetchResultSummary.classList.remove('hidden');

    if (notFound.length > 0) {
      const notFoundRows = notFound.map(({ query, reason }) => {
        const sig = query.targetName || '';
        const gtin = query.ean || '';
        const name = query.productName || '';
        const googleUrl = buildGoogleImagesUrl({ gtin, erpDescription: name });
        return { sig, gtin, name, reason: reason || 'Não encontrado', googleUrl };
      });

      el.fetchNotFoundList.innerHTML = `
        <div class="fetch-not-found-head">
          <strong>Faltantes para pesquisar (${notFoundRows.length})</strong>
          <div class="fetch-not-found-actions">
            <button type="button" class="btn btn-secondary btn-xs" id="btnCopyNotFound">Copiar SIG | GTIN | Nome</button>
            <button type="button" class="btn btn-secondary btn-xs" id="btnCsvNotFound">Baixar CSV</button>
          </div>
        </div>
        ${notFoundRows
          .map(
            (row) => `
            <div class="fetch-not-found-item">
              <div class="fetch-not-found-info">
                <div class="fetch-not-found-codes">
                  ${row.sig ? `<span>SIG: <code>${escapeHtml(row.sig)}</code></span>` : ''}
                  ${row.gtin ? `<span>GTIN: <code>${escapeHtml(row.gtin)}</code></span>` : ''}
                </div>
                ${row.name ? `<div class="fetch-not-found-name">${escapeHtml(row.name)}</div>` : ''}
                <div class="fetch-not-found-reason">${escapeHtml(row.reason)}</div>
              </div>
              <a class="btn btn-secondary btn-xs" href="${row.googleUrl}" target="_blank" rel="noopener noreferrer">Google Imagens</a>
            </div>
          `
          )
          .join('')}
      `;

      const copyBtn = el.fetchNotFoundList.querySelector('#btnCopyNotFound');
      copyBtn?.addEventListener('click', async () => {
        const tsv = notFoundRows.map((r) => `${r.sig}\t${r.gtin}\t${r.name}`).join('\n');
        try {
          await navigator.clipboard.writeText(tsv);
          showToast(`${notFoundRows.length} faltante(s) copiados (SIG | GTIN | Nome)!`, 'success');
        } catch {
          const ta = document.createElement('textarea');
          ta.value = tsv;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          showToast(`${notFoundRows.length} faltante(s) copiados (SIG | GTIN | Nome)!`, 'success');
        }
      });

      const csvBtn = el.fetchNotFoundList.querySelector('#btnCsvNotFound');
      csvBtn?.addEventListener('click', () => {
        const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const lines = [
          ['COD_SIG', 'GTIN', 'NOME', 'MOTIVO', 'GOOGLE_IMAGENS'].map(cell).join(';'),
          ...notFoundRows.map((r) => [r.sig, r.gtin, r.name, r.reason, r.googleUrl].map(cell).join(';')),
        ];
        const csv = '\uFEFF' + lines.join('\r\n');
        triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'faltantes-busca-sig.csv');
        showToast(`CSV com ${notFoundRows.length} faltante(s) baixado!`, 'success');
      });

      el.fetchNotFoundList.classList.remove('hidden');
    }

    showToast(
      foundCount > 0
        ? `${foundCount} ${foundCount === 1 ? 'imagem encontrada' : 'imagens encontradas'} e carregadas!`
        : 'Nenhuma imagem encontrada para os códigos informados.',
      foundCount > 0 ? 'success' : 'warning'
    );
  } finally {
    isFetchingBatch = false;
    cancelFetchRequested = false;
    el.btnStartFetch.disabled = false;
    el.btnStopFetch.textContent = 'Fechar';
  }
}

el.btnCloseFetchModal.addEventListener('click', closeFetchModal);
el.btnStopFetch.addEventListener('click', () => {
  if (isFetchingBatch) {
    cancelFetchRequested = true;
  } else {
    closeFetchModal();
  }
});
el.fetchImagesModal.addEventListener('click', (e) => {
  if (e.target === el.fetchImagesModal && !isFetchingBatch) closeFetchModal();
});
el.btnFillMissingFromRules.addEventListener('click', fillMissingFromRules);
el.btnStartFetch.addEventListener('click', startBatchFetch);

function closePreviewModal() {
  ++previewRender;
  resetComparison();
  clearPhotoDraft();
  el.previewModal.classList.remove('open');
  state.previewItemId = null;
}

el.btnCloseModal.addEventListener('click', closePreviewModal);
el.previewModal.addEventListener('click', (e) => {
  if (e.target === el.previewModal) closePreviewModal();
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (el.previewModal.classList.contains('open')) closePreviewModal();
  if (el.fetchImagesModal.classList.contains('open')) closeFetchModal();
  if (el.projectModal.classList.contains('open')) closeProjectModal();
  if (el.deleteProjectModal.classList.contains('open')) closeDeleteProjectModal();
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
    const match = computeMatch(img);
    const cfg = photoExportConfig(img, match, getResizeConfig());
    if (match.blocked) return showToast(match.blocked, 'warning');
    const bytes = await processImageToBytes(img, cfg);
    const mime = resolveMimeType(img.file, cfg.format);
    triggerBlobDownload(new Blob([bytes], { type: mime }), match.outputName);
    showToast(`Baixada: ${match.outputName}`, 'success');
  } catch {
    showToast(`Erro ao processar ${img.name}`, 'warning');
  }
}

async function exportZip(retryOnly = false) {
  if (zipRunning) return;
  const cfg = getResizeConfig();

  const queue = state.images
    .map((img) => ({ img, match: computeMatch(img) }))
    .filter((item) => includedInExport(item.match) &&
      (!retryOnly || zipFailures.has(item.img.id)));

  if (queue.length === 0) {
    showToast('Nenhuma imagem para exportar.', 'warning');
    return;
  }

  zipRunning = true;
  retryZip.disabled = true;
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
      try {
        const bytes = await processImageToBytes(img, photoExportConfig(img, match, cfg));
        const finalName = deduplicateName(match.outputName, usedNames);
        entries.push({ name: finalName, data: bytes });
        zipFailures.delete(img.id);
      } catch {
        zipFailures.set(img.id, img.name);
      }

      const pct = Math.round(((i + 1) / queue.length) * 100);
      el.progressFill.style.width = `${pct}%`;
      el.progressPct.textContent = `${pct}%`;

      await new Promise((r) => setTimeout(r, 0));
    }

    if (!entries.length) {
      showToast('Nenhuma imagem foi processada. Confira as falhas abaixo.', 'warning');
      return;
    }
    el.progressLabel.textContent = 'Montando arquivo ZIP...';
    const zipBlob = buildZipBlob(entries);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    triggerBlobDownload(zipBlob, `imagens-processadas-${stamp}.zip`);
    const failed = queue.length - entries.length;
    showToast(failed
      ? `ZIP com ${entries.length} imagem(ns). ${failed} falha(s) listada(s) abaixo.`
      : `ZIP gerado com ${entries.length} imagem(ns)!`, failed ? 'warning' : 'success');
  } catch (err) {
    console.error(err);
    showToast('Ocorreu um erro ao gerar o ZIP.', 'warning');
  } finally {
    zipRunning = false;
    el.progressWrap.classList.remove('visible');
    renderImages();
  }
}
el.btnDownloadZip.addEventListener('click', () => exportZip());
retryZip.addEventListener('click', () => exportZip(true));

el.btnExportCsv.addEventListener('click', () => {
  const cfg = getResizeConfig();

  const items = [];
  for (const img of state.images) {
    const match = computeMatch(img);
    if (!includedInExport(match)) continue;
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

// ============================================================
// ASYNC INITIALIZATION & RECOVERY AFTER F5
// ============================================================
async function initApp() {
  isHydratingProject = true;
  updateResizeControlsVisibility();
  parseRulesFromSideBySide();
  isHydratingProject = false;

  const { repository, fallbackReason } = await createProjectRepository();
  projectRepo = repository;

  await updateStorageIndicators(fallbackReason);
  if (fallbackReason) {
    showToast('IndexedDB indisponível — usando armazenamento temporário nesta sessão.', 'warning');
  }

  try {
    state.projects = await projectRepo.list();
    const appState = await projectRepo.getAppState();

    const restoredActive = appState.activeProjectId
      ? state.projects.find((p) => p.id === appState.activeProjectId) || null
      : null;

    if (restoredActive) {
      state.activeProjectId = restoredActive.id;
      if (appState.isDirty && appState.draftSnapshot) {
        applySnapshotToEditor(appState.draftSnapshot);
        state.isDirty = !snapshotsEqual(captureCurrentSnapshot(), restoredActive);
      } else {
        applySnapshotToEditor(restoredActive);
        state.isDirty = false;
      }
    } else {
      state.activeProjectId = null;
      state.isDirty = false;
      if (appState.draftSnapshot) {
        applySnapshotToEditor(appState.draftSnapshot);
      }
    }
  } catch (err) {
    handleStorageError(err, 'Não foi possível restaurar o estado anterior.');
  }

  renderProjectsUi();
  document.body.dataset.storageReady = projectRepo.isPersistent ? 'indexeddb' : 'memory';
}

async function* processedVersions() {
  const cfg = getResizeConfig();
  const queue = state.images.map(img => ({ img, match: computeMatch(img) }));
  for (const { img, match } of queue) {
    if (!match.selected || !match.matched || match.blocked) continue;
    const imageCfg = photoExportConfig(img, match, cfg);
    const bytes = await processImageToBytes(img, imageCfg);
    const file = new File([bytes], match.outputName, { type: resolveMimeType(img.file, imageCfg.format) });
    yield { id: match.selected.id, file };
  }
}

function* originalVersions() {
  for (const img of state.images) {
    const match = catalog.match(img, 'original', 1, '{seq}');
    if (match.selected && match.matched && !match.blocked) {
      yield { id: match.selected.id, file: img.file };
    }
  }
}

const catalog = setupCatalog({
  navigate: setActiveView, render: renderImages, notify: showToast,
  addFiles, download: triggerBlobDownload, versions: processedVersions, originals: originalVersions,
});

const account = setupAccount(setActiveView);

setupFichaEcommerce({
  navigate: setActiveView,
  notify: showToast,
  addFiles,
  download: triggerBlobDownload,
  listCatalogProducts: () => catalog.listProducts(),
  getAccessToken: () => account?.getAccessToken?.() || null,
});
initApp();

async function registerOfflineEditor() {
  const status = document.getElementById('offlineStatus');
  if (!window.isSecureContext || !('serviceWorker' in navigator)) {
    status.textContent = 'Modo offline indisponível';
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register(
      new URL('../sw.js', import.meta.url), { updateViaCache: 'none' }
    );
    const render = () => {
      if (registration.waiting && navigator.serviceWorker.controller) {
        status.textContent = 'Atualização disponível. Salve o trabalho e feche todas as abas do editor para atualizar.';
      } else if (registration.active?.state === 'activated') {
        status.textContent = 'Editor disponível offline';
      } else if (!registration.installing && !registration.active) {
        status.textContent = 'Modo offline indisponível';
      }
    };
    const observe = () => {
      registration.installing?.addEventListener('statechange', render);
      registration.active?.addEventListener('statechange', render);
      render();
    };
    registration.addEventListener('updatefound', observe);
    navigator.serviceWorker.addEventListener('controllerchange', render);
    observe();
  } catch {
    status.textContent = 'Modo offline indisponível';
  }
}

registerOfflineEditor();
