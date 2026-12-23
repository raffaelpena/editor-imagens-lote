// Loaded only when requested. Inference runs in the browser; the model is downloaded
// on first use and cached by the browser. No product image is uploaded to iLoveIMG.
const MODULE_URL = 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm';
let modulePromise;

export async function removePhotoBackground(file, { loadModel, progress } = {}) {
  const getModel = loadModel || (() => (modulePromise ||= import(MODULE_URL).catch(error => {
    modulePromise = undefined;
    throw error;
  })));
  const module = await getModel();
  const remove = module.default || module.removeBackground;
  if (typeof remove !== 'function') throw new Error('Modelo de remoção indisponível');
  const cutout = await remove(file, { model: 'isnet_quint8', device: 'cpu', progress });
  if (!(cutout instanceof Blob) || !cutout.size) throw new Error('O modelo não produziu uma imagem');
  return cutout;
}

export async function makeWhiteBackground(cutout, originalFile, { createBitmap = createImageBitmap, createCanvas = () => document.createElement('canvas') } = {}) {
  const bitmap = await createBitmap(cutout);
  try {
    const canvas = createCanvas();
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    const type = originalFile.type === 'image/webp' ? 'image/webp' : originalFile.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Falha ao compor fundo branco')), type, 0.95));
    return new File([blob], originalFile.name, { type });
  } finally {
    bitmap.close?.();
  }
}
