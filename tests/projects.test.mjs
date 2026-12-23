import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECT_SCHEMA_VERSION,
  StorageError,
  MemoryProjectRepository,
  validateProjectName,
  normalizeProjectSnapshot,
  snapshotsEqual,
  formatProjectSummary,
  createDefaultProjectSnapshot,
} from '../src/core/projects.js';

test('validateProjectName trims whitespace and rejects empty or overly long names', () => {
  assert.deepEqual(validateProjectName('  Lote   Bebidas  '), {
    valid: true,
    name: 'Lote Bebidas',
    error: null,
  });
  assert.equal(validateProjectName('   ').valid, false);
  assert.equal(validateProjectName('').valid, false);
  assert.equal(validateProjectName('a'.repeat(81)).valid, false);
  assert.equal(validateProjectName('a'.repeat(80)).valid, true);
});

test('normalizeProjectSnapshot sanitizes invalid values, computes rulesCount and omits session-only image counts', () => {
  const snap = normalizeProjectSnapshot({
    inputMode: 'invalid-mode',
    fromText: '7891242457058\n7891242457041\n',
    toText: '004636-1\n004637-0\n',
    imageCountSnapshot: 42,
    matchOptions: { ignoreExt: false, partialMatch: true, onlyMatched: true },
    resizeConfig: {
      enabled: true,
      mode: 'pad',
      width: 99999,
      height: 600,
      percent: 999,
      bgColor: 'not-a-color',
      padMargin: 50,
      format: 'image/webp',
      quality: 10,
    },
    viewMode: 'grid',
  });

  assert.equal(snap.inputMode, 'sideBySide');
  assert.equal(snap.rulesCount, 2);
  assert.equal('imageCountSnapshot' in snap, false);
  assert.deepEqual(snap.matchOptions, { ignoreExt: false, partialMatch: true, onlyMatched: true });
  assert.equal(snap.resizeConfig.width, 15000);
  assert.equal(snap.resizeConfig.height, 600);
  assert.equal(snap.resizeConfig.percent, 400);
  assert.equal(snap.resizeConfig.bgColor, '#ffffff');
  assert.equal(snap.resizeConfig.padMargin, 25);
  assert.equal(snap.resizeConfig.format, 'image/webp');
  assert.equal(snap.resizeConfig.quality, 30);
  assert.equal(snap.viewMode, 'grid');

  assert.throws(() => normalizeProjectSnapshot(null), (err) => err instanceof StorageError && err.code === 'INVALID_DATA');
  assert.throws(() => normalizeProjectSnapshot([]), (err) => err instanceof StorageError && err.code === 'INVALID_DATA');
});

test('snapshotsEqual accurately compares persisted fields for dirty tracking', () => {
  const base = createDefaultProjectSnapshot();
  assert.equal(snapshotsEqual(base, { ...base }), true);
  assert.equal(snapshotsEqual(base, { ...base, fromText: '004636-1' }), false);
  assert.equal(
    snapshotsEqual(base, { ...base, resizeConfig: { ...base.resizeConfig, width: 800 } }),
    false
  );
  // Extra transient keys must not cause false dirty flags
  assert.equal(snapshotsEqual(base, { ...base, transientImages: 5 }), true);
});

test('formatProjectSummary produces concise readable metadata', () => {
  const proj = {
    rulesCount: 1,
    resizeConfig: { enabled: true, mode: 'pad', width: 800, height: 800, format: 'image/jpeg' },
  };
  assert.equal(formatProjectSummary(proj), '1 regra • 800×800px (pad) • JPG');

  const disabled = {
    rulesCount: 0,
    resizeConfig: { enabled: false, mode: 'fit', width: 1000, height: 1000, format: 'original' },
  };
  assert.equal(formatProjectSummary(disabled), '0 regras • Resolução original • Original');
});

test('MemoryProjectRepository implements full canonical ProjectRepository contract with defensive copies and appState', async () => {
  const repo = new MemoryProjectRepository();
  assert.equal(repo.isPersistent, false);
  assert.deepEqual(await repo.list(), []);

  const p1 = await repo.create({
    name: 'Lote Limpeza',
    snapshot: {
      fromText: '004636-1',
      toText: '7891242457058',
      resizeConfig: { enabled: true, mode: 'pad', width: 800, height: 800, format: 'image/jpeg', quality: 90 },
    },
  });
  assert.ok(p1.id);
  assert.equal(p1.schemaVersion, PROJECT_SCHEMA_VERSION);
  assert.equal(p1.name, 'Lote Limpeza');
  assert.equal(p1.rulesCount, 1);

  // Defensive clone check
  p1.name = 'MUTATED';
  p1.resizeConfig.width = 1;
  const fetched = await repo.get(p1.id);
  assert.equal(fetched.name, 'Lote Limpeza');
  assert.equal(fetched.resizeConfig.width, 800);

  await new Promise((r) => setTimeout(r, 15));
  const p2 = await repo.create({ name: 'Lote Bebidas', snapshot: createDefaultProjectSnapshot() });

  const listed = await repo.list();
  assert.deepEqual(listed.map((p) => p.id), [p2.id, p1.id]);

  // App state persistence and activeProjectId cleanup on remove
  await repo.saveAppState({ activeProjectId: p2.id, isDirty: true, draftSnapshot: { fromText: 'X', toText: 'Y' } });
  const appState = await repo.getAppState();
  assert.equal(appState.activeProjectId, p2.id);
  assert.equal(appState.isDirty, true);
  assert.equal(appState.draftSnapshot.fromText, 'X');

  assert.equal(await repo.remove(p2.id), true);
  const stateAfterRemove = await repo.getAppState();
  assert.equal(stateAfterRemove.activeProjectId, null);
  assert.equal(stateAfterRemove.isDirty, false);

  // Update, rename, duplicate & typed error checks
  const updated = await repo.update(p1.id, {
    fromText: '004636-1\n004637-0',
    toText: '7891242457058\n7891242457041',
  });
  assert.equal(updated.rulesCount, 2);

  const renamed = await repo.rename(p1.id, 'Lote Limpeza Atualizado');
  assert.equal(renamed.name, 'Lote Limpeza Atualizado');
  await assert.rejects(() => repo.rename(p1.id, '   '), (e) => e instanceof StorageError && e.code === 'INVALID_DATA');
  await assert.rejects(() => repo.update('missing', {}), (e) => e instanceof StorageError && e.code === 'NOT_FOUND');

  const copy = await repo.duplicate(p1.id);
  assert.notEqual(copy.id, p1.id);
  assert.equal(copy.name, 'Lote Limpeza Atualizado (cópia)');
  assert.equal(copy.rulesCount, 2);

  assert.equal(await repo.remove(copy.id), true);
  assert.equal(await repo.remove('inexistente'), false);
  await repo.clearAppState();
  assert.equal((await repo.getAppState()).draftSnapshot, null);
  repo.close();
});
