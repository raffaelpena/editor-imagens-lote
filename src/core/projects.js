// Project domain model, validation, canonical ProjectRepository contract & MemoryProjectRepository
// Shared identically by MemoryProjectRepository (fallback/tests) and IndexedDbProjectRepository (src/storage/idb.js).

import { parseSideBySideText } from './rules.js';

export const PROJECT_SCHEMA_VERSION = 2;

export const DEFAULT_MATCH_OPTIONS = Object.freeze({
  ignoreExt: true,
  partialMatch: false,
  onlyMatched: false,
});

export const DEFAULT_RESIZE_CONFIG = Object.freeze({
  enabled: true,
  mode: 'fit',
  width: 1000,
  height: 1000,
  percent: 50,
  bgColor: '#ffffff',
  transparentBg: false,
  padMargin: 0,
  autoTrim: true,
  stripSideBanner: true,
  enhanceQuality: true,
  adaptiveEnhance: false,
  noUpscale: false,
  format: 'original',
  quality: 95,
});

const VALID_INPUT_MODES = new Set(['sideBySide', 'excel']);
const VALID_RESIZE_MODES = new Set(['fit', 'pad', 'cover', 'stretch', 'percent']);
const VALID_FORMATS = new Set(['original', 'image/jpeg', 'image/png', 'image/webp']);
const VALID_VIEW_MODES = new Set(['list', 'grid']);

/**
 * Typed storage error shared across Memory and IndexedDB repositories.
 * Codes: 'UNAVAILABLE' | 'QUOTA_EXCEEDED' | 'INVALID_DATA' | 'NOT_FOUND' | 'TRANSACTION_FAILED'
 */
export class StorageError extends Error {
  constructor(code, message, cause = null) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
    if (cause !== null && cause !== undefined) {
      this.cause = cause;
    }
  }
}

export function generateProjectId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function clampInt(val, min, max, fallback) {
  const num = parseInt(val, 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function validateProjectName(rawName) {
  const name = String(rawName ?? '').replace(/\s+/g, ' ').trim();
  if (!name) {
    return { valid: false, name: '', error: 'Informe um nome para o projeto.' };
  }
  if (name.length > 80) {
    return { valid: false, name, error: 'O nome do projeto deve ter no máximo 80 caracteres.' };
  }
  return { valid: true, name, error: null };
}

export function createDefaultProjectSnapshot() {
  return {
    inputMode: 'sideBySide',
    fromText: '',
    toText: '',
    rulesCount: 0,
    matchOptions: { ...DEFAULT_MATCH_OPTIONS },
    resizeConfig: { ...DEFAULT_RESIZE_CONFIG },
    viewMode: 'list',
  };
}

export function assertValidSnapshotObject(raw) {
  if (raw === undefined) return;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new StorageError('INVALID_DATA', 'Dados do projeto inválidos: esperado um objeto.');
  }
  if (raw.matchOptions !== undefined && (raw.matchOptions === null || typeof raw.matchOptions !== 'object' || Array.isArray(raw.matchOptions))) {
    throw new StorageError('INVALID_DATA', 'Opções de correspondência do projeto inválidas.');
  }
  if (raw.resizeConfig !== undefined && (raw.resizeConfig === null || typeof raw.resizeConfig !== 'object' || Array.isArray(raw.resizeConfig))) {
    throw new StorageError('INVALID_DATA', 'Configurações de redimensionamento do projeto inválidas.');
  }
}

/**
 * Normalizes ONLY the fields actually persisted for a project:
 * rules, inputMode, matchOptions, resizeConfig and viewMode.
 * Images loaded in the editor are session-only and intentionally NOT counted or persisted here.
 */
export function normalizeProjectSnapshot(raw = {}) {
  assertValidSnapshotObject(raw);
  const base = createDefaultProjectSnapshot();
  const fromText = typeof raw.fromText === 'string' ? raw.fromText : '';
  const toText = typeof raw.toText === 'string' ? raw.toText : '';
  const parsed = parseSideBySideText(fromText, toText);

  const rawMatch = raw.matchOptions || {};
  const rawResize = raw.resizeConfig || {};

  return {
    inputMode: VALID_INPUT_MODES.has(raw.inputMode) ? raw.inputMode : base.inputMode,
    fromText,
    toText,
    rulesCount: parsed.rules.length,
    matchOptions: {
      ignoreExt: typeof rawMatch.ignoreExt === 'boolean' ? rawMatch.ignoreExt : base.matchOptions.ignoreExt,
      partialMatch: typeof rawMatch.partialMatch === 'boolean' ? rawMatch.partialMatch : base.matchOptions.partialMatch,
      onlyMatched: typeof rawMatch.onlyMatched === 'boolean' ? rawMatch.onlyMatched : base.matchOptions.onlyMatched,
    },
    resizeConfig: {
      enabled: typeof rawResize.enabled === 'boolean' ? rawResize.enabled : base.resizeConfig.enabled,
      mode: VALID_RESIZE_MODES.has(rawResize.mode) ? rawResize.mode : base.resizeConfig.mode,
      width: rawResize.width === '' || rawResize.width === 0 ? 0 : clampInt(rawResize.width, 1, 15000, base.resizeConfig.width),
      height: rawResize.height === '' || rawResize.height === 0 ? 0 : clampInt(rawResize.height, 1, 15000, base.resizeConfig.height),
      percent: clampInt(rawResize.percent, 5, 400, base.resizeConfig.percent),
      bgColor: typeof rawResize.bgColor === 'string' && /^#[0-9a-f]{6}$/i.test(rawResize.bgColor)
        ? rawResize.bgColor.toLowerCase()
        : base.resizeConfig.bgColor,
      transparentBg: typeof rawResize.transparentBg === 'boolean' ? rawResize.transparentBg : base.resizeConfig.transparentBg,
      padMargin: clampInt(rawResize.padMargin, 0, 25, base.resizeConfig.padMargin),
      autoTrim: typeof rawResize.autoTrim === 'boolean' ? rawResize.autoTrim : base.resizeConfig.autoTrim,
      stripSideBanner: typeof rawResize.stripSideBanner === 'boolean' ? rawResize.stripSideBanner : base.resizeConfig.stripSideBanner,
      enhanceQuality: typeof rawResize.enhanceQuality === 'boolean' ? rawResize.enhanceQuality : base.resizeConfig.enhanceQuality,
      adaptiveEnhance: typeof rawResize.adaptiveEnhance === 'boolean' ? rawResize.adaptiveEnhance : base.resizeConfig.adaptiveEnhance,
      noUpscale: typeof rawResize.noUpscale === 'boolean' ? rawResize.noUpscale : base.resizeConfig.noUpscale,
      format: VALID_FORMATS.has(rawResize.format) ? rawResize.format : base.resizeConfig.format,
      quality: clampInt(rawResize.quality, 30, 100, base.resizeConfig.quality),
    },
    viewMode: VALID_VIEW_MODES.has(raw.viewMode) ? raw.viewMode : base.viewMode,
  };
}

export function snapshotsEqual(a, b) {
  const na = normalizeProjectSnapshot(a);
  const nb = normalizeProjectSnapshot(b);
  return (
    na.inputMode === nb.inputMode &&
    na.fromText === nb.fromText &&
    na.toText === nb.toText &&
    na.viewMode === nb.viewMode &&
    na.matchOptions.ignoreExt === nb.matchOptions.ignoreExt &&
    na.matchOptions.partialMatch === nb.matchOptions.partialMatch &&
    na.matchOptions.onlyMatched === nb.matchOptions.onlyMatched &&
    na.resizeConfig.enabled === nb.resizeConfig.enabled &&
    na.resizeConfig.mode === nb.resizeConfig.mode &&
    na.resizeConfig.width === nb.resizeConfig.width &&
    na.resizeConfig.height === nb.resizeConfig.height &&
    na.resizeConfig.percent === nb.resizeConfig.percent &&
    na.resizeConfig.bgColor === nb.resizeConfig.bgColor &&
    na.resizeConfig.transparentBg === nb.resizeConfig.transparentBg &&
    na.resizeConfig.padMargin === nb.resizeConfig.padMargin &&
    na.resizeConfig.autoTrim === nb.resizeConfig.autoTrim &&
    na.resizeConfig.stripSideBanner === nb.resizeConfig.stripSideBanner &&
    na.resizeConfig.enhanceQuality === nb.resizeConfig.enhanceQuality &&
    na.resizeConfig.adaptiveEnhance === nb.resizeConfig.adaptiveEnhance &&
    na.resizeConfig.noUpscale === nb.resizeConfig.noUpscale &&
    na.resizeConfig.format === nb.resizeConfig.format &&
    na.resizeConfig.quality === nb.resizeConfig.quality
  );
}

export function cloneProjectRecord(project) {
  return {
    schemaVersion: project.schemaVersion ?? PROJECT_SCHEMA_VERSION,
    id: String(project.id),
    name: String(project.name),
    createdAt: String(project.createdAt),
    updatedAt: String(project.updatedAt),
    ...normalizeProjectSnapshot(project),
  };
}

export function createDefaultAppState() {
  return {
    activeProjectId: null,
    draftSnapshot: null,
    isDirty: false,
    updatedAt: null,
  };
}

export function normalizeAppState(raw = {}) {
  if (raw === null || raw === undefined) return createDefaultAppState();
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new StorageError('INVALID_DATA', 'Estado da aplicação inválido.');
  }
  const activeProjectId = typeof raw.activeProjectId === 'string' && raw.activeProjectId.trim()
    ? raw.activeProjectId.trim()
    : null;
  const draftSnapshot = raw.draftSnapshot ? normalizeProjectSnapshot(raw.draftSnapshot) : null;
  const isDirty = Boolean(raw.isDirty && activeProjectId);
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null;
  return { activeProjectId, draftSnapshot, isDirty, updatedAt };
}

export function formatProjectSummary(project) {
  const rulesPart = `${project.rulesCount} ${project.rulesCount === 1 ? 'regra' : 'regras'}`;
  const rc = project.resizeConfig || DEFAULT_RESIZE_CONFIG;
  let sizePart = 'Resolução original';
  if (rc.enabled) {
    sizePart = rc.mode === 'percent'
      ? `Escala ${rc.percent}%`
      : `${rc.width || 'Auto'}×${rc.height || 'Auto'}px (${rc.mode})`;
  }
  const fmtMap = {
    original: 'Original',
    'image/jpeg': 'JPG',
    'image/png': 'PNG',
    'image/webp': 'WebP',
  };
  const fmtPart = fmtMap[rc.format] || 'Original';
  return `${rulesPart} • ${sizePart} • ${fmtPart}`;
}

/**
 * Canonical ProjectRepository contract (implemented by both MemoryProjectRepository and IndexedDbProjectRepository):
 *  - isPersistent: boolean
 *  - list(): Promise<Project[]>
 *  - get(id): Promise<Project | null>
 *  - create({ name, snapshot }): Promise<Project>
 *  - update(id, snapshot): Promise<Project>
 *  - rename(id, newName): Promise<Project>
 *  - duplicate(id, customName?): Promise<Project>
 *  - remove(id): Promise<boolean>
 *  - clear(): Promise<void>
 *  - getAppState(): Promise<AppState>
 *  - saveAppState(patch): Promise<AppState>
 *  - clearAppState(): Promise<void>
 *  - close(): void
 */
export class MemoryProjectRepository {
  constructor(initialProjects = []) {
    this.isPersistent = false;
    this._store = new Map();
    this._appState = createDefaultAppState();
    for (const p of initialProjects) {
      if (p && p.id) {
        this._store.set(p.id, cloneProjectRecord(p));
      }
    }
  }

  async list() {
    return Array.from(this._store.values())
      .map(cloneProjectRecord)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id) {
    const found = this._store.get(id);
    return found ? cloneProjectRecord(found) : null;
  }

  async create({ name, snapshot = {} } = {}) {
    const check = validateProjectName(name);
    if (!check.valid) throw new StorageError('INVALID_DATA', check.error);

    const normalized = normalizeProjectSnapshot(snapshot);
    const now = new Date().toISOString();
    const project = {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id: generateProjectId(),
      name: check.name,
      createdAt: now,
      updatedAt: now,
      ...normalized,
    };
    this._store.set(project.id, cloneProjectRecord(project));
    return cloneProjectRecord(project);
  }

  async update(id, snapshot = {}) {
    const existing = this._store.get(id);
    if (!existing) throw new StorageError('NOT_FOUND', 'Projeto não encontrado.');

    const normalized = normalizeProjectSnapshot(snapshot);
    const updated = {
      ...existing,
      ...normalized,
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id: existing.id,
      name: existing.name,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };
    this._store.set(id, cloneProjectRecord(updated));
    return cloneProjectRecord(updated);
  }

  async rename(id, newName) {
    const existing = this._store.get(id);
    if (!existing) throw new StorageError('NOT_FOUND', 'Projeto não encontrado.');

    const check = validateProjectName(newName);
    if (!check.valid) throw new StorageError('INVALID_DATA', check.error);

    const updated = {
      ...existing,
      name: check.name,
      updatedAt: new Date().toISOString(),
    };
    this._store.set(id, cloneProjectRecord(updated));
    return cloneProjectRecord(updated);
  }

  async duplicate(id, customName) {
    const existing = this._store.get(id);
    if (!existing) throw new StorageError('NOT_FOUND', 'Projeto não encontrado.');

    const baseName = customName || `${existing.name} (cópia)`;
    const truncated = baseName.length > 80 ? baseName.slice(0, 80).trim() : baseName;
    return this.create({ name: truncated, snapshot: existing });
  }

  async remove(id) {
    const deleted = this._store.delete(id);
    if (deleted && this._appState.activeProjectId === id) {
      this._appState = {
        ...this._appState,
        activeProjectId: null,
        isDirty: false,
        updatedAt: new Date().toISOString(),
      };
    }
    return deleted;
  }

  async clear() {
    this._store.clear();
    this._appState = createDefaultAppState();
  }

  async getAppState() {
    return normalizeAppState(this._appState);
  }

  async saveAppState(patch = {}) {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new StorageError('INVALID_DATA', 'Estado da aplicação inválido.');
    }
    const merged = normalizeAppState({
      ...this._appState,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    this._appState = merged;
    return normalizeAppState(merged);
  }

  async clearAppState() {
    this._appState = createDefaultAppState();
  }

  close() {}
}
