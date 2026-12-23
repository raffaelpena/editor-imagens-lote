import test from 'node:test';
import assert from 'node:assert/strict';
import { removePhotoBackground, makeWhiteBackground } from '../src/core/background-removal.js';

test('remoção usa o arquivo original e retorna recorte transparente', async () => {
  const original = new Blob(['foto'], { type: 'image/jpeg' });
  let received;
  const cutout = new Blob(['png'], { type: 'image/png' });
  const result = await removePhotoBackground(original, { loadModel: async () => ({ default: async (file, options) => {
    received = { file, options };
    return cutout;
  } }) });
  assert.equal(result, cutout);
  assert.equal(received.file, original);
  assert.equal(received.options.model, 'isnet_quint8');
});

test('resultado sem imagem falha sem substituir a foto', async () => {
  await assert.rejects(removePhotoBackground(new Blob(['foto']), { loadModel: async () => ({ default: async () => new Blob([]) }) }));
});

test('fundo branco é desenhado antes do recorte e mantém nome e formato', async () => {
  const calls = [];
  const bitmap = { width: 20, height: 30, close() { calls.push('close'); } };
  const canvas = { getContext() { return { set fillStyle(value) { calls.push(value); }, fillRect() { calls.push('white'); }, drawImage() { calls.push('image'); } }; }, toBlob(callback, type) { calls.push(type); callback(new Blob(['result'], { type })); } };
  const original = new File(['old'], 'produto.jpg', { type: 'image/jpeg' });
  const result = await makeWhiteBackground(new Blob(['cutout']), original, { createBitmap: async () => bitmap, createCanvas: () => canvas });
  assert.equal(result.name, 'produto.jpg');
  assert.equal(result.type, 'image/jpeg');
  assert.deepEqual(calls, ['#ffffff', 'white', 'image', 'image/jpeg', 'close']);
});
