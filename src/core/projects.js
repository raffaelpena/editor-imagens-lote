// Project domain model, validation and storage-agnostic MemoryProjectRepository
// Designed so Substage 2.2 can swap in IndexedDbProjectRepository with the exact same async contract.

import { parseSideBySideText } from './rules.js';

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
  noUpscale: false,
  format: 'original',
  quality: 92,
});

const VALID_INPUT_MODES = new Set(['sideBySide', 'excel']);
const VALID_RESIZE_MODES = new Set(['fit', 'pad', 'cover', 'stretch', 'percent']);
const VALID_FORMATS = new Set(['original', 'image/jpeg', 'image/png', 'image/webp']);
const VALID_VIEW_MODES = new Set(['list', 'grid']);

function generateId() {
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
    imageCountSnapshot: 0,
  };
}

export function normalizeProjectSnapshot(raw = {}) {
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
      percent: clampInt(rawResize.percent, 5, 300, base.resizeConfig.percent),
      bgColor: typeof rawResize.bgColor === 'string' && /^#[0-9a-f]{6}$/i.test(rawResize.bgColor)
        ? rawResize.bgColor
        : base.resizeConfig.bgColor,
      transparentBg: typeof rawResize.transparentBg === 'boolean' ? rawResize.transparentBg : base.resizeConfig.transparentBg,
      padMargin: clampInt(rawResize.padMargin, 0, 25, base.resizeConfig.padMargin),
      noUpscale: typeof rawResize.noUpscale === 'boolean' ? rawResize.noUpscale : base.resizeConfig.noUpscale,
      format: VALID_FORMATS.has(rawResize.format) ? rawResize.format : base.resizeConfig.format,
      quality: clampInt(rawResize.quality, 30, 100, base.resizeConfig.quality),
    },
    viewMode: VALID_VIEW_MODES.has(raw.viewMode) ? raw.viewMode : base.viewMode,
    imageCountSnapshot: clampInt(raw.imageCountSnapshot, 0, 100000, 0),
  };
}

function cloneProject(project) {
  return {
    ...project,
    matchOptions: { ...project.matchOptions },
    resizeConfig: { ...project.resizeConfig },
  };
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

export class MemoryProjectRepository {
  constructor(initialProjects = []) {
    this._store = new Map();
    for (const p of initialProjects) {
      if (p && p.id) {
        this._store.set(p.id, cloneProject(p));
      }
    }
  }

  async list() {
    return Array.from(this._store.values())
      .map(cloneProject)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id) {
    const found = this._store.get(id);
    return found ? cloneProject(found) : null;
  }

  async create({ name, snapshot = {} }) {
    const check = validateProjectName(name);
    if (!check.valid) throw new Error(check.error);

    const now = new Date().toISOString();
    const project = {
      id: generateId(),
      name: check.name,
      createdAt: now,
      updatedAt: now,
      ...normalizeProjectSnapshot(snapshot),
    };
    this._store.set(project.id, cloneProject(project));
    return cloneProject(project);
  }

  async update(id, snapshot = {}) {
    const existing = this._store.get(id);
    if (!existing) throw new Error('Projeto não encontrado.');

    const updated = {
      ...existing,
      ...normalizeProjectSnapshot(snapshot),
      id: existing.id,
      name: existing.name,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };
    this._store.set(id, cloneProject(updated));
    return cloneProject(updated);
  }

  async rename(id, newName) {
    const existing = this._store.get(id);
    if (!existing) throw new Error('Projeto não encontrado.');

    const check = validateProjectName(newName);
    if (!check.valid) throw new Error(check.error);

    const updated = {
      ...existing,
      name: check.name,
      updatedAt: new Date().toISOString(),
    };
    this._store.set(id, cloneProject(updated));
    return cloneProject(updated);
  }

  async duplicate(id, customName) {
    const existing = this._store.get(id);
    if (!existing) throw new Error('Projeto não encontrado.');

    const baseName = customName || `${existing.name} (cópia)`;
    const truncated = baseName.length > 80 ? baseName.slice(0, 80).trim() : baseName;
    return this.create({ name: truncated, snapshot: existing });
  }

  async remove(id) {
    return this._store.delete(id);
  }

  async clear() {
    this._store.clear();
  }
}
