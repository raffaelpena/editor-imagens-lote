import test from 'node:test';
import assert from 'node:assert/strict';
import { requestGeminiPhoto } from '../src/core/gemini-photo.js';

const prepared = async () => ({ imageBase64: 'YQ==', mimeType: 'image/jpeg' });

test('avaliação exige login e envia foto somente após ação explícita', async () => {
  let calls = 0;
  const fetchImpl = async (_url, options) => {
    calls++;
    assert.equal(options.headers.Authorization, 'Bearer token');
    assert.equal(JSON.parse(options.body).action, 'analyze-photo');
    return { ok: true, json: async () => ({ quality: 'conferir', issues: ['Rótulo pouco legível'] }) };
  };
  await assert.rejects(requestGeminiPhoto(new Blob(['a']), 'analyze-photo', null, { fetchImpl, prepare: prepared }), /Entre em Conta/);
  assert.equal(calls, 0);
  const result = await requestGeminiPhoto(new Blob(['a']), 'analyze-photo', 'token', { fetchImpl, prepare: prepared });
  assert.equal(result.quality, 'conferir');
  assert.equal(calls, 1);
});

test('melhoria retorna arquivo para conferência e rejeita resposta sem imagem', async () => {
  const source = new File(['old'], 'produto.jpg', { type: 'image/jpeg' });
  const file = await requestGeminiPhoto(source, 'improve-photo', 'token', {
    prepare: prepared,
    fetchImpl: async () => ({ ok: true, json: async () => ({ mimeType: 'image/png', imageBase64: 'cG5n' }) }),
  });
  assert.equal(file.type, 'image/png');
  assert.equal(await file.text(), 'png');
  await assert.rejects(requestGeminiPhoto(source, 'improve-photo', 'token', {
    prepare: prepared,
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
  }), /imagem válida/);
});
