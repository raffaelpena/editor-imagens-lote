import { escapeHtml as esc } from '../core/csv-exporter.js';
import { splitFilename } from '../core/rules.js';
import { product, indexProducts, catalogMatch, parseSheet, validGtin, mergeCodes } from './model.js';
import { openCatalog, listProducts, saveProducts, removeProduct, getPhotos, addPhotos, removePhoto } from './storage.js';

export function setupCatalog({ navigate, render, notify, addFiles, download, versions, originals }) {
  const byId = id => document.getElementById(id);
  const source = byId('renameSource');
  const pattern = byId('catalogPattern');
  const custom = byId('catalogTemplate');
  const form = byId('productForm');
  const results = byId('catalogResults');
  const search = byId('catalogSearch');
  const message = byId('catalogMessage');
  const photoList = byId('photoList');
  let db, editing, pendingImage, products = [], index = new Map(), urls = [];
  const enabled = () => source.value === 'catalog';

  function report(error) {
    const text = error.name === 'QuotaExceededError' ? 'Espaço local insuficiente.' : error.message;
    message.textContent = text;
    message.className = 'catalog-error';
    notify(text, 'warning');
  }

  function updateMode() {
    byId('classicRules').classList.toggle('hidden', source.value !== 'rules');
    byId('catalogOptions').classList.toggle('hidden', !enabled());
    custom.classList.toggle('hidden', pattern.value !== 'custom');
    if (source.value === 'none') {
      const scope = byId('exportScope');
      const onlyMatched = byId('optOnlyMatched');
      if (scope && scope.value !== 'all') scope.value = 'all';
      if (onlyMatched) onlyMatched.checked = false;
    }
    render();
  }
  source.onchange = pattern.onchange = custom.oninput = updateMode;

  function draw() {
    const query = search.value.trim().toLowerCase();
    const filtered = products.filter(p => [p.name, p.supplier, ...p.gtins, ...p.sigs]
      .some(field => field.toLowerCase().includes(query)));
    byId('catalogCount').textContent = filtered.length + ' de ' + products.length;
    results.innerHTML = filtered.map(p => `
      <article class="catalog-item">
        <div><strong>${esc(p.name)}</strong> · ${esc(p.supplier || 'Sem fornecedor')}
          <small>GTIN · ${esc(p.gtins.join(', ') || '—')}</small>
          <small>SIG · ${esc(p.sigs.join(', ') || '—')}</small>
          ${p.invalid.length ? '<small class="catalog-error">Código interno: ' + esc(p.invalid.join(', ')) + '</small>' : ''}
        </div>
        <button class="btn btn-secondary btn-sm" data-edit="${p.id}">Editar e fotos</button>
        <button class="btn btn-danger-ghost btn-sm" data-delete="${p.id}">Excluir</button>
      </article>`).join('') || (products.length ? 'Nenhum resultado.' : 'Cadastre um produto ou importe uma planilha.');
  }
  search.oninput = draw;

  async function refresh() {
    products = (await listProducts(db)).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    index = indexProducts(products);
    draw();
    render();
  }

  function clearPhotos() {
    urls.forEach(url => URL.revokeObjectURL(url));
    urls = [];
    photoList.replaceChildren();
  }

  async function showPhotos(id) {
    const photos = await getPhotos(db, id);
    if (editing !== id) return;
    clearPhotos();
    for (const photo of photos) {
      const url = URL.createObjectURL(photo.file);
      urls.push(url);
      const row = document.createElement('div');
      row.className = 'catalog-item';
      row.innerHTML = `<img src="${url}" alt=""><div>${esc(photo.file.name)}
        <small>${photo.kind} · ${new Date(photo.created).toLocaleString('pt-BR')}</small></div>
        <button class="btn btn-secondary btn-sm">Usar no editor</button>
        <button class="btn btn-secondary btn-sm">Baixar</button>
        <button class="btn btn-danger-ghost btn-sm">Excluir</button>`;
      const [use, save, remove] = row.querySelectorAll('button');
      use.onclick = async () => {
        await addFiles([photo.file], id);
        navigate('editor');
      };
      save.onclick = () => download(photo.file, photo.file.name);
      remove.onclick = async () => {
        if (!confirm('Excluir esta versão da foto?')) return;
        try { await removePhoto(db, photo.id); await showPhotos(id); } catch (err) { report(err); }
      };
      photoList.append(row);
    }
  }

  form.onreset = () => {
    editing = null;
    pendingImage = null;
    byId('attachLabel').classList.add('hidden');
    clearPhotos();
    byId('productHeading').textContent = 'Novo produto';
    byId('productPhotos').classList.add('hidden');
    message.textContent = '';
  };

  async function edit(p) {
    form.reset();
    editing = p.id;
    for (const key of ['name', 'supplier', 'gtin', 'sig']) form.elements[key].value = p[key];
    for (const key of ['gtins', 'sigs']) form.elements[key].value = p[key].slice(1).join('|');
    byId('productHeading').textContent = 'Editar produto';
    byId('productPhotos').classList.remove('hidden');
    await showPhotos(p.id);
  }

  results.onclick = async event => {
    const { edit: editId, delete: deleteId } = event.target.dataset;
    const p = products.find(item => item.id === (editId || deleteId));
    if (!p) return;
    try {
      if (editId) {
        await edit(p);
        form.elements.name.focus();
      } else if (confirm('Excluir ' + p.name + ' e todas as suas fotos locais?')) {
        await removeProduct(db, p.id);
        if (editing === p.id) form.reset();
        await refresh();
      }
    } catch (err) { report(err); }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    try {
      let entry = product({ ...Object.fromEntries(new FormData(form)), id: editing });
      const attach = pendingImage && form.elements.attach.checked ? pendingImage.file : null;
      const photos = Array.from(form.elements.originals.files);
      for (const file of photos) {
        if (!/^image\/(png|jpeg|webp|gif|bmp)$/.test(file.type)) throw Error('Formato de foto inválido.');
        (await createImageBitmap(file)).close();
      }
      if (attach) photos.push(attach);
      try {
        await saveProducts(db, [entry], Boolean(editing), false, photos);
      } catch (error) {
        if (!error.existing) throw error;
        const existing = error.existing;
        const dialog = byId('catalogConflict');
        byId('conflictDetail').textContent = existing.name + ' · ' + (existing.supplier || 'Sem fornecedor')
          + '. O vínculo mantém o nome e o fornecedor existentes. Apenas SIGs do mesmo fornecedor serão adicionados.';
        dialog.querySelector('[value="merge"]').textContent = photos.length ? 'Vincular códigos e fotos ao existente' : 'Vincular códigos ao existente';
        dialog.returnValue = 'cancel';
        const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
        dialog.showModal();
        await closed;
        if (dialog.returnValue === 'open') return await edit(existing);
        if (dialog.returnValue === 'merge') {
          entry = mergeCodes(existing, entry);
          await saveProducts(db, [entry], true, false, photos);
        } else if (dialog.returnValue === 'separate') {
          await saveProducts(db, [entry], Boolean(editing), true, photos);
        } else return;
      }
      if (pendingImage) pendingImage.productId = entry.id;
      search.value = '';
      await refresh();
      await edit(entry);
      notify(photos.length ? 'Produto e fotos salvos neste navegador.' : 'Produto salvo neste navegador.', 'success');
    } catch (err) { report(err); }
  };

  byId('catalogSheet').onchange = async ({ target }) => {
    const file = target.files[0];
    target.value = '';
    if (!file) return;
    try {
      const entries = parseSheet(await file.text());
      await saveProducts(db, entries);
      message.textContent = '';
      search.value = '';
      await refresh();
      notify(entries.length + ' produtos importados.', 'success');
    } catch (err) { report(err); }
  };

  byId('photoFiles').onchange = async ({ target }) => {
    const id = editing;
    const files = Array.from(target.files);
    target.value = '';
    try {
      for (const file of files) {
        if (!/^image\/(png|jpeg|webp|gif|bmp)$/.test(file.type)) throw Error('Formato de foto inválido.');
        (await createImageBitmap(file)).close();
      }
      await addPhotos(db, id, files.map(file => ({ file, kind: 'Original' })));
      await showPhotos(id);
    } catch (err) { report(err); }
  };

  async function saveBatch(button, files, kind) {
    button.disabled = true;
    let count = 0;
    try {
      for await (const { id, file } of files()) {
        await addPhotos(db, id, [{ file, kind }]);
        count++;
      }
      if (editing) await showPhotos(editing);
      notify(count ? count + ' versões salvas neste navegador.' : 'Nenhuma foto vinculada.', 'info');
    } catch (err) { report(Error(count + ' versões salvas. ' + err.message)); }
    finally { button.disabled = false; }
  }
  byId('saveVersions').onclick = event => saveBatch(event.currentTarget, versions, 'Processada');
  byId('saveOriginals').onclick = event => saveBatch(event.currentTarget, originals, 'Original');

  byId('navCatalog').onclick = () => navigate('catalog');
  byId('navCatalog').disabled = true;
  openCatalog().then(async connection => {
    db = connection;
    await refresh();
    byId('navCatalog').disabled = false;
    const catalogOpt = source.querySelector('option[value="catalog"]');
    if (catalogOpt) catalogOpt.disabled = false;
    window.addEventListener('focus', () => refresh().catch(report));
  }).catch(() => {
    byId('navCatalog').textContent = 'Catálogo indisponível';
    notify('Não foi possível abrir o catálogo local.', 'warning');
  });

  return {
    enabled,
    listProducts: () => products.slice(),
    match(img, format, sequence, template = pattern.value === 'custom' ? custom.value : pattern.value) {
      return catalogMatch(img, index, template, format, sequence, products);
    },
    quick(img) {
      const base = splitFilename(img.name).base;
      form.reset();
      pendingImage = img;
      byId('attachLabel').classList.remove('hidden');
      form.elements[validGtin(base) ? 'gtin' : 'sig'].value = base;
      navigate('catalog');
      form.elements.name.focus();
    },
  };
}
