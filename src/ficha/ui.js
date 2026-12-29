// Controlador isolado da aba "Ficha E-commerce"
// Plugado em src/app.js via injeção de dependências (mesmo padrão de setupCatalog e setupAccount).

import { escapeHtml } from '../core/csv-exporter.js';
import { fetchAndValidateImage, photoQualityNotice } from '../core/image-fetcher.js';
import { PET_CATEGORIES } from './categories.js';
import { classifyWmsRule } from './wms-rules.js';
import {
  DEFAULT_ERP_NAME_LIMIT,
  parseBatchFichaLines,
  createFichaItem,
  generateInitialFields,
  restoreMissingFields,
  savedProductData,
  applyFieldsToItem,
  getItemOverallStatus,
  buildFichaCsv,
  buildDownloadReportCsv,
} from './model.js';
import { createFichaStorage } from './storage.js';
import {
  buildGoogleImagesUrl,
  buildTargetPhotoFilename,
  findOfficialPhotoForItem,
  findProductDataForItem,
  searchWebForItem,
  loadPhotoFromManualUrl,
  fetchImageViaEdgeProxy,
  enrichBatchWithAi,
  wrapManualFileForItem,
  exportFichaPhotosZip,
} from './service.js';

export function setupFichaEcommerce({ navigate, notify, addFiles, download, listCatalogProducts, getAccessToken }) {
  const view = document.getElementById('viewFicha');
  const navBtn = document.getElementById('navFicha');
  if (!view || !navBtn) return { refresh: () => {} };

  navBtn.addEventListener('click', () => navigate('ficha'));

  // Estado local 100% isolado desta aba
  let storage = null;
  let items = [];
  let erpLimit = DEFAULT_ERP_NAME_LIMIT;
  let activeFilter = 'all'; // 'all' | 'pending' | 'ready' | 'alert'
  let searchQuery = '';
  let isSearchingBatch = false;
  const searchingData = new Set();
  const webResults = new Map();
  let cancelBatch = false;
  let baseZipFile = null;

  // Blobs/Files da sessão (NUNCA salvos no IndexedDB EditorImagensFicha)
  const sessionPhotos = new Map(); // itemId -> { file, objectUrl }

  async function setPhotoDimensions(item, file) {
    try {
      const bitmap = await createImageBitmap(file);
      item.photoWidth = bitmap.width;
      item.photoHeight = bitmap.height;
      bitmap.close();
    } catch {
      item.photoWidth = 0;
      item.photoHeight = 0;
    }
  }

  function setSessionPhoto(itemId, file) {
    const prev = sessionPhotos.get(itemId);
    if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
    if (!file) {
      sessionPhotos.delete(itemId);
      return;
    }
    sessionPhotos.set(itemId, { file, objectUrl: URL.createObjectURL(file) });
  }

  function clearAllSessionPhotos() {
    for (const entry of sessionPhotos.values()) {
      if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
    }
    sessionPhotos.clear();
  }

  async function copyText(text, label) {
    const val = String(text || '').trim();
    if (!val) {
      notify(`${label} está vazio.`, 'warning');
      return;
    }
    try {
      await navigator.clipboard.writeText(val);
      notify(`${label} copiado!`, 'success');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = val;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      notify(`${label} copiado!`, 'success');
    }
  }

  // Renderização inicial da estrutura estática dentro de #viewFicha
  view.innerHTML = `
    <div class="ficha-layout">
      <section class="card">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">Ficha E-commerce — Enriquecimento em Lote</h2>
            <span class="badge badge-blue" id="fichaTotalBadge">0 itens</span>
          </div>
          <div class="ficha-header-controls">
            <label class="ficha-limit-control" title="Limite máximo de caracteres para a Descrição de Cupom">
              <span>Limite Cupom:</span>
              <input type="number" id="fichaErpLimit" min="10" max="80" value="${DEFAULT_ERP_NAME_LIMIT}" />
              <div class="ficha-limit-chips" id="fichaLimitChips">
                <button type="button" class="btn btn-ghost btn-xs" data-limit="20">20</button>
                <button type="button" class="btn btn-ghost btn-xs" data-limit="25">25</button>
                <button type="button" class="btn btn-ghost btn-xs" data-limit="30">30</button>
                <button type="button" class="btn btn-ghost btn-xs" data-limit="35">35</button>
                <button type="button" class="btn btn-ghost btn-xs" data-limit="40">40</button>
              </div>
            </label>
          </div>
        </div>

        <div class="card-body">
          <div class="ficha-import-grid">
            <div class="ficha-import-box">
              <div class="field-label">
                <span>Colar itens em lote (<code>COD SIG | GTIN | Descrição ERP [| URL Página]</code> — aceita Tab do Excel, <code>;</code> ou <code>|</code>)</span>
              </div>
              <textarea
                id="fichaBatchInput"
                class="code-area"
                rows="4"
                spellcheck="false"
                placeholder="000300-0&#9;7898256301674&#9;QUATREE GOURMET GATO FILHOTE 1KG&#9;https://www.petz.com.br/produto/...&#10;130240-0&#9;7891000248010&#9;CAT CHOW ADULTO CARNE 10,1KG"
              ></textarea>
              <div class="ficha-import-actions">
                <button type="button" class="btn btn-primary btn-sm" id="fichaBtnAddLines">+ Adicionar linhas</button>
                <button type="button" class="btn btn-secondary btn-sm" id="fichaBtnImportCatalog">Puxar do Catálogo GTIN / SIG</button>
              </div>
            </div>
          </div>
        </div>

        <div class="images-toolbar">
          <div class="filter-group" id="fichaFilterGroup">
            <button type="button" class="filter-btn active" data-filter="all">Todos (<span id="fichaCntAll">0</span>)</button>
            <button type="button" class="filter-btn" data-filter="pending">Pendentes (<span id="fichaCntPending">0</span>)</button>
            <button type="button" class="filter-btn" data-filter="ready">Prontos (<span id="fichaCntReady">0</span>)</button>
            <button type="button" class="filter-btn" data-filter="alert">Com alerta (<span id="fichaCntAlert">0</span>)</button>
          </div>
          <div class="ficha-toolbar-right">
            <input type="text" id="fichaSearchInput" class="search-input" placeholder="Filtrar por SIG, GTIN ou nome..." />
            <button type="button" class="btn btn-primary btn-sm" id="fichaBtnSearchAll">Buscar fotos faltantes</button>
            <button type="button" class="btn btn-primary btn-sm" id="fichaBtnEnrichAll" title="Enriquece textos e categorias em lotes de até 10 itens via Gemini (requer login em Conta e equipe)">Enriquecer lote com IA</button>
            <button type="button" class="btn btn-secondary btn-sm" id="fichaBtnSendAll">Enviar fotos p/ Editor</button>
            <button type="button" class="btn btn-secondary btn-sm" id="fichaBtnExportCsv">Exportar CSV</button>
            <button type="button" class="btn btn-danger-ghost btn-sm" id="fichaBtnClear">Limpar</button>
          </div>
        </div>

        <div class="ficha-zip-bar">
          <div class="ficha-zip-options">
            <label class="ficha-zip-check" title="Enquadra cada foto em 800×600 com fundo branco puro e respiro de 84%">
              <input type="checkbox" id="fichaZipResize" checked />
              <span>Padronizar 800×600 (respiro 84%)</span>
            </label>
            <label class="ficha-zip-check" title="Recorta bordas brancas sobrando, limpa fundo branco e aplica nitidez leve HD">
              <input type="checkbox" id="fichaZipEnhanceHd" checked />
              <span>Melhoria HD</span>
            </label>
            <label class="btn btn-ghost btn-xs ficha-zip-picker" for="fichaBaseZipInput" title="Opcional: selecione um ZIP já pronto para mesclar (fotos novas da Ficha substituem códigos repetidos)">
              Mesclar ZIP base...
            </label>
            <input type="file" id="fichaBaseZipInput" accept=".zip,application/zip" class="hidden" />
            <span class="ficha-zip-base-tag hidden" id="fichaBaseZipTag">
              <span id="fichaBaseZipName"></span>
              <button type="button" class="btn btn-ghost btn-xs" id="fichaBaseZipClear" title="Remover ZIP base">×</button>
            </span>
          </div>
          <div class="ficha-zip-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="fichaBtnExportZip" title="Baixa as fotos prontas renomeadas como <COD_SIG>.jpg em um ZIP (mesclando com o ZIP base se selecionado)">Baixar ZIP fotos</button>
            <button type="button" class="btn btn-secondary btn-sm" id="fichaBtnDownloadReport" title="Baixa relatorio_download_sig.csv com status BAIXADA / PENDENTE_MANUAL e links">Relatório CSV</button>
          </div>
        </div>

        <div class="ficha-progress-bar hidden" id="fichaProgressWrap">
          <div class="progress-text">
            <span id="fichaProgressLabel">Buscando fotos oficiais...</span>
            <span id="fichaProgressPct">0%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" id="fichaProgressFill"></div>
          </div>
        </div>

        <div class="ficha-list" id="fichaList">
          <div class="empty-state">
            <strong>Nenhum item na Ficha E-commerce ainda.</strong>
            <p>Cole linhas no campo acima (<code>COD SIG | GTIN | Descrição ERP</code>) ou clique em <strong>Puxar do Catálogo GTIN / SIG</strong>.</p>
          </div>
        </div>
      </section>
    </div>
  `;

  const q = (id) => document.getElementById(id);
  const dom = {
    totalBadge: q('fichaTotalBadge'),
    erpLimitInput: q('fichaErpLimit'),
    limitChips: q('fichaLimitChips'),
    batchInput: q('fichaBatchInput'),
    btnAddLines: q('fichaBtnAddLines'),
    btnImportCatalog: q('fichaBtnImportCatalog'),
    filterGroup: q('fichaFilterGroup'),
    cntAll: q('fichaCntAll'),
    cntPending: q('fichaCntPending'),
    cntReady: q('fichaCntReady'),
    cntAlert: q('fichaCntAlert'),
    searchInput: q('fichaSearchInput'),
    btnSearchAll: q('fichaBtnSearchAll'),
    btnEnrichAll: q('fichaBtnEnrichAll'),
    btnSendAll: q('fichaBtnSendAll'),
    btnExportCsv: q('fichaBtnExportCsv'),
    btnClear: q('fichaBtnClear'),
    zipResize: q('fichaZipResize'),
    zipEnhanceHd: q('fichaZipEnhanceHd'),
    baseZipInput: q('fichaBaseZipInput'),
    baseZipTag: q('fichaBaseZipTag'),
    baseZipName: q('fichaBaseZipName'),
    baseZipClear: q('fichaBaseZipClear'),
    btnExportZip: q('fichaBtnExportZip'),
    btnDownloadReport: q('fichaBtnDownloadReport'),
    progressWrap: q('fichaProgressWrap'),
    progressLabel: q('fichaProgressLabel'),
    progressPct: q('fichaProgressPct'),
    progressFill: q('fichaProgressFill'),
    list: q('fichaList'),
  };

  function categoryOptionsHtml(selected) {
    return '<option value="">Conferir categoria</option>' + PET_CATEGORIES.map(
      (cat) => `<option value="${escapeHtml(cat)}"${cat === selected ? ' selected' : ''}>${escapeHtml(cat)}</option>`
    ).join('');
  }

  function updateLock(button, locked) {
    button.setAttribute('aria-pressed', String(locked));
    button.textContent = locked ? 'Protegido' : 'Automático';
    button.title = locked ? 'Permitir atualizações da busca e da IA' : 'Proteger este campo da busca e da IA';
  }

  function render() {
    let pendingCount = 0;
    let readyCount = 0;
    let alertCount = 0;

    const enriched = items.map((item) => {
      const status = getItemOverallStatus(item, erpLimit);
      if (status === 'ready') readyCount++;
      else if (status === 'alert') alertCount++;
      else pendingCount++;
      return { item, status };
    });

    dom.totalBadge.textContent = `${items.length} ${items.length === 1 ? 'item' : 'itens'}`;
    dom.cntAll.textContent = items.length;
    dom.cntPending.textContent = pendingCount;
    dom.cntReady.textContent = readyCount;
    dom.cntAlert.textContent = alertCount;
    dom.btnExportCsv.disabled = items.length === 0;
    dom.btnDownloadReport.disabled = items.length === 0;
    dom.btnExportZip.disabled = items.length === 0 && !baseZipFile;
    dom.btnClear.disabled = items.length === 0;

    const filtered = enriched.filter(({ item, status }) => {
      if (activeFilter !== 'all' && status !== activeFilter) return false;
      if (searchQuery) {
        const hay = `${item.codSig} ${item.gtin} ${item.erpDescription} ${item.ecommerceName} ${item.manufacturer} ${item.wmsRule}`.toLowerCase();
        if (!hay.includes(searchQuery)) return false;
      }
      return true;
    });

    if (items.length === 0) {
      dom.list.innerHTML = `
        <div class="empty-state">
          <strong>Nenhum item na Ficha E-commerce ainda.</strong>
          <p>Cole linhas no campo acima (<code>COD SIG | GTIN | Descrição ERP</code>) ou clique em <strong>Puxar do Catálogo GTIN / SIG</strong>.</p>
        </div>
      `;
      return;
    }

    if (filtered.length === 0) {
      dom.list.innerHTML = `<div class="empty-state">Nenhum item corresponde ao filtro atual.</div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const { item, status } of filtered) {
      const card = document.createElement('article');
      card.className = `ficha-card ficha-status-${status}`;
      card.dataset.id = item.id;

      const session = sessionPhotos.get(item.id);
      const thumbSrc = session?.objectUrl || item.photoUrl || '';
      const erpLen = (item.erpShortName || '').length;
      const overLimit = erpLen > erpLimit;

      const compatBadgeClass =
        item.photoStatus === 'ok'
          ? 'badge-green'
          : item.photoStatus === 'check'
            ? 'badge-amber'
            : ['mismatch', 'not_found', 'lookup_failed'].includes(item.photoStatus)
              ? 'badge-danger'
              : 'badge-gray';

      const compatLabel =
        item.photoStatus === 'searching'
          ? 'Buscando foto...'
          : item.photoCompatLabel ||
            (item.photoStatus === 'pending' ? 'Foto pendente' : 'Sem foto');

      const wmsClass =
        item.wmsTone === 'blue'
          ? 'badge-blue'
          : item.wmsTone === 'amber'
            ? 'badge-amber'
            : item.wmsTone === 'green'
              ? 'badge-green'
              : 'badge-gray';

      const googleUrl = buildGoogleImagesUrl(item);
      const safeFoundPageUrl =
        typeof item.photoPageUrl === 'string' && /^https:\/\//i.test(item.photoPageUrl)
          ? item.photoPageUrl
          : '';
      const dimsText =
        item.photoWidth && item.photoHeight ? `${item.photoWidth}×${item.photoHeight}px` : '';
      const originMeta = [dimsText, item.photoSource].filter(Boolean).join(' · ');
      const targetFilename = buildTargetPhotoFilename(item, session?.file?.type || 'image/jpeg');

      card.innerHTML = `
        <div class="ficha-card-head">
          <div class="ficha-card-ids">
            ${item.codSig ? `<span class="ficha-code-pill">SIG: <strong>${escapeHtml(item.codSig)}</strong></span>` : ''}
            ${item.gtin ? `<span class="ficha-code-pill">GTIN: <strong>${escapeHtml(item.gtin)}</strong></span>` : ''}
            <span class="ficha-erp-orig">${escapeHtml(item.erpDescription || item.grounding?.officialTitle || 'Use Buscar foto ou informe a descrição ERP')}</span>
          </div>
          <div class="ficha-card-badges">
            <span class="badge ${wmsClass}" title="${escapeHtml(item.wmsReason || '')}">WMS: ${escapeHtml(item.wmsRule)}</span>
            ${item.sentToEditor ? '<span class="badge badge-green">No Editor ✓</span>' : ''}
            ${item.gtin ? `<button type="button" class="btn btn-secondary btn-xs" data-action="search-data"
              ${searchingData.has(item.id) ? 'disabled' : ''}>${searchingData.has(item.id) ? 'Buscando dados…' : 'Buscar dados'}</button>` : ''}
            ${item.gtin || item.erpDescription || item.ecommerceName ? `<button type="button" class="btn btn-secondary btn-xs" data-action="search-web"
              ${webResults.get(item.id)?.pending ? 'disabled' : ''}>Pesquisar na web</button>` : ''}
            <button type="button" class="btn btn-secondary btn-xs" data-action="enrich-ai" title="Gerar textos e categoria com IA usando grounding real">Gerar com IA</button>
            <button type="button" class="btn btn-danger-ghost btn-xs" data-action="remove" title="Remover item">Remover</button>
          </div>
        </div>

        ${webResults.has(item.id) ? `<div class="ficha-data-source" role="status">
          ${escapeHtml(webResults.get(item.id).message)}
          ${webResults.get(item.id).links?.length ? '<ul>' + webResults.get(item.id).links.map(link =>
            `<li><a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.title || link.url)}</a></li>`).join('') + '</ul>' : ''}
        </div>` : ''}
        ${item.grounding?.source ? `<div class="ficha-data-source">Dados de ${escapeHtml((item.grounding.sources || [item.grounding.source]).join(', '))}</div>` : ''}
        ${item.aiConflictAlert ? `<div class="ficha-conflict-banner"><strong>Conflito detectado pela IA:</strong> ${escapeHtml(item.aiConflictAlert)}</div>` : ''}

        <div class="ficha-card-body">
          <!-- Coluna Foto + Fallback -->
          <div class="ficha-photo-col">
            <div class="ficha-photo-box" role="button" aria-label="Selecionar foto do produto" tabindex="0" data-action="photo-dropzone" title="Arraste uma foto aqui, clique para escolher ou foque e pressione Ctrl+V">
              ${
                thumbSrc
                  ? `<img src="${escapeHtml(thumbSrc)}" alt="${escapeHtml(item.ecommerceName || item.codSig)}" />`
                  : `<div class="ficha-photo-empty">Sem foto<br /><small>Arraste, clique ou Ctrl+V</small></div>`
              }
              <input type="file" accept="image/*" class="hidden" data-action="photo-file-input" />
            </div>

            <div class="ficha-photo-meta" role="status">
              <span class="badge ${compatBadgeClass}">${escapeHtml(compatLabel)}</span>
              ${originMeta ? `<small class="ficha-photo-origin">${escapeHtml(originMeta)}</small>` : ''}
              ${['check', 'mismatch'].includes(item.photoStatus) && item.photoTitle ? `<small>${escapeHtml(item.photoTitle)}</small>` : ''}
              ${thumbSrc && photoQualityNotice(item.photoWidth, item.photoHeight)
                ? `<small class="badge badge-amber">${escapeHtml(photoQualityNotice(item.photoWidth, item.photoHeight))}</small>` : ''}
              ${item.photoCompatDetails?.length ? `<small class="ficha-compat-detail">${escapeHtml(item.photoCompatDetails.join(' | '))}</small>` : ''}
            </div>

            <div class="ficha-photo-actions">
              <button type="button" class="btn btn-primary btn-xs" data-action="search-photo">Buscar foto</button>
              ${
                item.photoCandidates?.length > 1
                  ? `<button type="button" class="btn btn-secondary btn-xs" data-action="next-angle">Ângulo (${(item.photoCandidateIndex || 0) + 1}/${item.photoCandidates.length})</button>`
                  : ''
              }
              ${item.photoStatus === 'check' && thumbSrc ? '<button type="button" class="btn btn-secondary btn-xs" data-action="confirm-photo">Confirmar foto</button>' : ''}
              <a class="btn btn-secondary btn-xs" href="${googleUrl}" target="_blank" rel="noopener noreferrer">Google Imagens</a>
              ${
                safeFoundPageUrl && (!thumbSrc || item.photoStatus !== 'ok')
                  ? `<a class="btn btn-ghost btn-xs" href="${escapeHtml(safeFoundPageUrl)}" target="_blank" rel="noopener noreferrer" data-role="found-page-link" title="Abrir página do produto localizada para copiar a imagem">Abrir página encontrada</a>`
                  : ''
              }
            </div>

            <div class="ficha-url-row">
              <input type="url" class="ficha-url-input" data-field="manualUrl" aria-label="URL da imagem ou página do produto" placeholder="Colar URL da imagem ou página do produto..." />
              <button type="button" class="btn btn-secondary btn-xs" data-action="apply-url">Usar</button>
            </div>

            <button
              type="button"
              class="btn btn-primary btn-sm ficha-send-btn"
              data-action="send-editor"
              ${(session?.file || item.photoUrl) && item.photoStatus === 'ok' ? '' : 'disabled'}
              title="Envia para o Editor em Lote já renomeada como ${escapeHtml(targetFilename)}"
            >
              Enviar p/ Editor (${escapeHtml(targetFilename)})
            </button>
          </div>

          <!-- Coluna Campos E-commerce -->
          <div class="ficha-fields-col">
            <div class="ficha-field">
              <div class="field-label">
                <span>Nome Padrão E-commerce</span>
                <button type="button" class="btn btn-ghost btn-xs" data-action="copy" data-copy="ecommerceName">Copiar</button>
              </div>
              <input type="text" data-field="ecommerceName" value="${escapeHtml(item.ecommerceName)}" />
            </div>

            <div class="ficha-field-row">
              <div class="ficha-field">
                <div class="field-label"><span>Nome Fabricante</span></div>
                <input type="text" data-field="manufacturer" value="${escapeHtml(item.manufacturer)}" placeholder="Ex.: Nestlé Purina" />
              </div>

              <div class="ficha-field">
                <div class="field-label">
                  <span>Descrição de Cupom</span>
                  <div style="display:flex; align-items:center; gap:6px;">
                    <span class="ficha-char-counter${overLimit ? ' over' : ''}" data-role="erp-counter">${erpLen}/${erpLimit}</span>
                    <button type="button" class="btn btn-ghost btn-xs" data-action="copy" data-copy="erpShortName">Copiar</button>
                  </div>
                </div>
                <input type="text" data-field="erpShortName" class="${overLimit ? 'input-over-limit' : ''}" value="${escapeHtml(item.erpShortName)}" />
              </div>
            </div>

            <div class="ficha-field">
              <div class="field-label">
                <span>Categoria</span>
                <button type="button" class="btn btn-ghost btn-xs" data-action="copy" data-copy="category">Copiar</button>
              </div>
              <select data-field="category">${categoryOptionsHtml(item.category)}</select>
            </div>

            <div class="ficha-field">
              <div class="field-label">
                <span>Descrição Linear</span>
                <button type="button" class="btn btn-ghost btn-xs" data-action="copy" data-copy="linearDescription">Copiar</button>
              </div>
              <textarea rows="4" data-field="linearDescription">${escapeHtml(item.linearDescription)}</textarea>
            </div>
          </div>
        </div>
      `;

      for (const field of card.querySelectorAll('.ficha-field')) {
        const input = field.querySelector('[data-field]');
        const key = input.dataset.field;
        const header = field.querySelector('.field-label');
        const label = header.querySelector('span');
        input.setAttribute('aria-label', label.textContent);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-xs ficha-lock';
        button.dataset.action = 'toggle-lock';
        button.dataset.lock = key;
        button.setAttribute('aria-label', 'Proteger campo ' + label.textContent);
        updateLock(button, !!item.lockedFields?.[key]);
        label.after(button);
      }
      frag.appendChild(card);
    }

    dom.list.innerHTML = '';
    dom.list.appendChild(frag);
  }

  async function saveItem(item) {
    item.updatedAt = new Date().toISOString();
    if (storage) await storage.putItem(item);
  }

  async function recoverCatalogFields(rows) {
    const missing = rows.filter(it => it.gtin && !it.erpDescription);
    if (!missing.length) return;
    let catalog = [];
    try {
      catalog = await listCatalogProducts?.() || [];
    } catch {
      // O catálogo é opcional e não deve impedir a abertura das fichas salvas.
    }
    for (const item of missing) {
      const matches = catalog.filter(p => p.gtins?.includes(item.gtin) && p.name);
      const data = savedProductData(item) || (matches.length === 1
        ? { officialTitle: matches[0].name, source: 'Catálogo GTIN' } : null);
      restoreMissingFields(item, erpLimit, data);
    }
  }

  async function searchDataForSingle(item) {
    if (searchingData.has(item.id)) return;
    searchingData.add(item.id);
    render();
    try {
      const data = await findProductDataForItem(item, { accessToken: getAccessToken?.() });
      if (!items.includes(item)) return;
      if (!data) {
        notify('Nenhum catálogo retornou dados compatíveis com este GTIN e a descrição da ficha.', 'warning');
        return;
      }
      item.grounding = data;
      restoreMissingFields(item, erpLimit, data);
      const fields = generateInitialFields(item.erpDescription, item.manufacturer, erpLimit, data);
      applyFieldsToItem(item, fields, erpLimit);
      await saveItem(item);
      notify('Dados do catálogo aplicados à ficha.', 'success');
    } catch {
      notify('Não foi possível consultar os dados do produto.', 'warning');
    } finally {
      searchingData.delete(item.id);
      render();
    }
  }

  async function searchPhotoForSingle(item) {
    const hasPhoto = () => sessionPhotos.has(item.id) || !!item.photoUrl;
    const manual = () => hasPhoto() && (item.photoManual || /manual|Arquivo|Ctrl\+V/i.test(item.photoSource));
    if (manual()) return notify('Foto manual preservada.', 'info');
    if (item.photoStatus === 'searching') return;
    const previous = item.photoStatus;
    item.photoStatus = 'searching';
    render();
    try {
      const res = await findOfficialPhotoForItem(item, { accessToken: getAccessToken?.(), rejectLogos: true });
      if (manual() || !items.includes(item)) return;
      if (hasPhoto() && (!res.file || res.photoStatus !== 'ok')) {
        item.photoStatus = previous;
        notify(res.photoCompatLabel + '. Foto anterior preservada.', 'warning');
        render();
        return;
      }
      item.photoManual = false;
      item.photoStatus = res.photoStatus;
      item.photoEvidence = res.photoEvidence;
      item.photoDarkBackground = Boolean(res.photoDarkBackground);
      item.photoSource = res.photoSource;
      item.photoTitle = res.photoTitle;
      item.photoUrl = res.photoUrl;
      item.photoPageUrl = res.photoPageUrl || item.photoPageUrl || '';
      item.photoWidth = res.photoWidth;
      item.photoHeight = res.photoHeight;
      item.photoCompatLabel = res.photoCompatLabel;
      item.photoCompatDetails = res.photoCompatDetails;
      item.photoCandidates = res.photoCandidates;
      item.photoCandidateIndex = res.photoCandidateIndex;
      if (res.grounding) {
        item.grounding = res.grounding;
        restoreMissingFields(item, erpLimit);
        const upgraded = generateInitialFields(item.erpDescription, item.manufacturer, erpLimit, res.grounding);
        applyFieldsToItem(item, upgraded, erpLimit, { respectLocks: true });
      }
      if (res.file) {
        if (!item.photoWidth || !item.photoHeight) {
          await setPhotoDimensions(item, res.file);
        }
        setSessionPhoto(item.id, res.file);
      }
      await saveItem(item);
    } catch {
      if (manual() || !items.includes(item)) return;
      if (hasPhoto()) {
        item.photoStatus = previous;
        notify('Erro na busca. Foto anterior preservada.', 'warning');
        render();
        return;
      }
      item.photoStatus = 'lookup_failed';
      item.photoCompatLabel = 'Falha de consulta';
      await saveItem(item);
    }
    render();
  }

  async function sendItemToEditor(item, navigateAfter = true) {
    if (item.photoStatus !== 'ok') return false;
    let file = sessionPhotos.get(item.id)?.file || null;
    if (!file && item.photoUrl) {
      // Se o usuário recarregou a página (F5) e só havia URL salva no IndexedDB, rebaixa o blob na hora
      let res = await fetchAndValidateImage(item.photoUrl);
      const token = typeof getAccessToken === 'function' ? getAccessToken() : null;
      if ((!res.ok || !res.blob) && token) {
        res = await fetchImageViaEdgeProxy(item.photoUrl, token);
      }
      if (res.ok && res.blob) {
        const fname = buildTargetPhotoFilename(item, res.blob.type || 'image/jpeg');
        file = new File([res.blob], fname, { type: res.blob.type || 'image/jpeg' });
        setSessionPhoto(item.id, file);
      }
    }
    if (!file) {
      notify('Nenhuma foto carregada para enviar ao Editor.', 'warning');
      return false;
    }
    // Garante o nome exato <COD_SIG>.jpg antes de enviar
    const targetName = buildTargetPhotoFilename(item, file.type || 'image/jpeg');
    const renamedFile = file.name === targetName ? file : new File([file], targetName, { type: file.type || 'image/jpeg' });
    await addFiles([renamedFile], item.catalogProductId || null, {
      photoGtin: item.gtin,
      photoProductName: item.erpDescription || item.ecommerceName,
      originalPhotoUrl: item.photoUrl,
      photoEdit: item.photoDarkBackground ? { removeDark: true } : undefined,
      source: item.photoSource,
    });
    item.sentToEditor = true;
    await saveItem(item);
    render();
    if (navigateAfter) {
      notify(`Foto ${targetName} enviada ao Editor em Lote!`, 'success');
      navigate('editor');
    }
    return true;
  }

  // ============================================================
  // EVENTOS DA ABA
  // ============================================================
  async function updateErpLimit(val) {
    const num = Math.max(10, Math.min(80, parseInt(val, 10) || DEFAULT_ERP_NAME_LIMIT));
    erpLimit = num;
    dom.erpLimitInput.value = String(num);
    for (const item of items) {
      if (!item.lockedFields?.erpShortName) {
        item.erpShortName = generateInitialFields(item.erpDescription, item.manufacturer, num, item.grounding).erpShortName;
      }
    }
    if (storage) {
      await storage.setSetting('erpLimit', num);
      await storage.putMany(items);
    }
    render();
  }

  dom.erpLimitInput.addEventListener('change', () => updateErpLimit(dom.erpLimitInput.value));
  dom.limitChips.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-limit]');
    if (btn) updateErpLimit(btn.dataset.limit);
  });

  dom.btnAddLines.addEventListener('click', async () => {
    const parsed = parseBatchFichaLines(dom.batchInput.value);
    if (!parsed.length) {
      notify('Cole ao menos uma linha (COD SIG | GTIN | Descrição ERP).', 'warning');
      return;
    }
    const created = parsed.map((row) => createFichaItem(row, erpLimit));
    await recoverCatalogFields(created);
    items = [...created, ...items];
    if (storage) await storage.putMany(created);
    dom.batchInput.value = '';
    notify(`${created.length} ${created.length === 1 ? 'item adicionado' : 'itens adicionados'} à Ficha E-commerce!`, 'success');
    render();
  });

  dom.btnImportCatalog.addEventListener('click', async () => {
    const catalogProducts = typeof listCatalogProducts === 'function' ? listCatalogProducts() : [];
    if (!catalogProducts.length) {
      notify('Nenhum produto cadastrado no Catálogo GTIN / SIG ainda.', 'warning');
      return;
    }
    const existingKeys = new Set(
      items.map((it) => `${it.codSig}|${it.gtin}`.toLowerCase())
    );
    const created = [];
    for (const p of catalogProducts) {
      const codSig = p.sigs?.[0] || '';
      const gtin = p.gtins?.[0] || '';
      const key = `${codSig}|${gtin}`.toLowerCase();
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      created.push(
        createFichaItem(
          {
            codSig,
            gtin,
            erpDescription: p.name || '',
            manufacturer: p.supplier || '',
            catalogProductId: p.id,
          },
          erpLimit
        )
      );
    }
    if (!created.length) {
      notify('Todos os produtos do Catálogo GTIN / SIG já estão na Ficha.', 'info');
      return;
    }
    items = [...created, ...items];
    if (storage) await storage.putMany(created);
    notify(`${created.length} ${created.length === 1 ? 'produto importado' : 'produtos importados'} do Catálogo!`, 'success');
    render();
  });

  dom.filterGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-btn');
    if (!btn) return;
    dom.filterGroup.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    activeFilter = btn.dataset.filter;
    render();
  });

  dom.searchInput.addEventListener('input', () => {
    searchQuery = dom.searchInput.value.trim().toLowerCase();
    render();
  });

  dom.btnSearchAll.addEventListener('click', async () => {
    if (isSearchingBatch) {
      cancelBatch = true;
      return;
    }
    const targets = items.filter((it) => ['pending', 'check', 'not_found', 'lookup_failed'].includes(it.photoStatus) && !it.photoManual);
    if (!targets.length) {
      notify('Não há itens pendentes de foto.', 'info');
      return;
    }
    isSearchingBatch = true;
    cancelBatch = false;
    dom.btnSearchAll.textContent = 'Parar busca';
    dom.progressWrap.classList.remove('hidden');

    const counts = { confirmed: 0, review: 0, missing: 0, failed: 0 };
    let completed = 0;
    let cursor = 0;
    const concurrency = Math.min(4, targets.length);
    try {
      const worker = async () => {
        while (!cancelBatch) {
          const idx = cursor++;
          if (idx >= targets.length) break;
          const it = targets[idx];
          dom.progressLabel.textContent = `Buscando (${completed + 1}/${targets.length}): ${it.codSig || it.gtin || it.erpDescription}`;
          await searchPhotoForSingle(it);
          if (it.photoStatus === 'ok' && it.photoEvidence === 'gtin') counts.confirmed++;
          if (it.photoStatus === 'check') counts.review++;
          if (it.photoStatus === 'not_found') counts.missing++;
          if (it.photoStatus === 'lookup_failed') counts.failed++;
          completed++;
          const pct = Math.round((completed / targets.length) * 100);
          dom.progressFill.style.width = `${pct}%`;
          dom.progressPct.textContent = `${pct}%`;
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      notify(`${counts.confirmed} confirmadas pelo GTIN · ${counts.review} para conferir · ${counts.missing} sem foto · ${counts.failed} consultas incompletas.`,
        counts.confirmed > 0 ? 'success' : 'warning');
    } finally {
      isSearchingBatch = false;
      cancelBatch = false;
      dom.btnSearchAll.textContent = 'Buscar fotos faltantes';
      setTimeout(() => dom.progressWrap.classList.add('hidden'), 1500);
    }
  });

  async function enrichItemsWithAiFlow(targetItems) {
    if (isSearchingBatch) return notify('Aguarde o processamento em andamento.', 'info');
    const token = typeof getAccessToken === 'function' ? getAccessToken() : null;
    if (!token) {
      notify('Para enriquecer textos com IA, faça login em "Conta e equipe". O fluxo local continua funcionando normalmente.', 'warning');
      return;
    }
    if (!targetItems.length) return;

    isSearchingBatch = true;
    cancelBatch = false;
    dom.btnEnrichAll.textContent = 'Parar IA';
    dom.progressWrap.classList.remove('hidden');

    let updated = 0;
    try {
      const chunkSize = 10;
      for (let start = 0; start < targetItems.length; start += chunkSize) {
        if (cancelBatch) break;
        const chunk = targetItems.slice(start, start + chunkSize);
        dom.progressLabel.textContent = `Enriquecendo com IA (${Math.min(start + chunk.length, targetItems.length)}/${targetItems.length})...`;

        const results = await enrichBatchWithAi(chunk, {
          erpLimit, accessToken: token,
          onSource: async (item, source) => {
            if (cancelBatch || !items.includes(item)) return;
            item.grounding = source;
            restoreMissingFields(item, erpLimit, source);
            await saveItem(item);
          },
        });
        for (const r of results) {
          if (cancelBatch) break;
          const match = chunk.find(it => it.id === r.itemId);
          if (!match || !items.includes(match)) continue;
          applyFieldsToItem(
            match,
            {
              ecommerceName: r.nome_ecommerce,
              manufacturer: r.nome_fabricante,
              erpShortName: r.nome_erp,
              category: r.categoria,
              linearDescription: r.descricao_linear,
            },
            erpLimit,
            { respectLocks: true }
          );
          match.aiConflictAlert = r.alerta_conflito || '';
          restoreMissingFields(match, erpLimit);
          await saveItem(match);
          updated++;
        }

        const pct = Math.round((Math.min(start + chunk.length, targetItems.length) / targetItems.length) * 100);
        dom.progressFill.style.width = `${pct}%`;
        dom.progressPct.textContent = `${pct}%`;
        render();
      }
      const complete = updated === targetItems.length && !cancelBatch;
      notify((cancelBatch ? 'IA interrompida. ' : '') + updated + ' de ' + targetItems.length +
        ' fichas processadas pela IA.', complete ? 'success' : 'warning');
    } catch (err) {
      notify(err?.message || 'Erro ao enriquecer com IA.', 'warning');
    } finally {
      isSearchingBatch = false;
      cancelBatch = false;
      render();
      dom.btnEnrichAll.textContent = 'Enriquecer lote com IA';
      setTimeout(() => dom.progressWrap.classList.remove('hidden'), 1500);
    }
  }

  dom.btnEnrichAll.addEventListener('click', async () => {
    if (isSearchingBatch) {
      cancelBatch = true;
      return;
    }
    if (!items.length) {
      notify('Adicione itens na Ficha E-commerce primeiro.', 'warning');
      return;
    }
    await enrichItemsWithAiFlow(items);
  });

  dom.btnSendAll.addEventListener('click', async () => {
    const ready = items.filter((it) => (sessionPhotos.has(it.id) || it.photoUrl) && it.photoStatus === 'ok');
    if (!ready.length) {
      notify('Nenhuma foto compatível pronta para enviar ao Editor.', 'warning');
      return;
    }
    let sent = 0;
    for (const it of ready) {
      if (await sendItemToEditor(it, false)) sent++;
    }
    if (sent > 0) {
      notify(`${sent} ${sent === 1 ? 'foto enviada' : 'fotos enviadas'} para o Editor em Lote!`, 'success');
      navigate('editor');
    }
  });

  dom.btnExportCsv.addEventListener('click', () => {
    if (!items.length) return;
    const csv = buildFichaCsv(items);
    const stamp = new Date().toISOString().slice(0, 10);
    download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `ficha-ecommerce-${stamp}.csv`);
    notify(`CSV exportado com ${items.length} ${items.length === 1 ? 'item' : 'itens'}!`, 'success');
  });

  dom.btnDownloadReport.addEventListener('click', () => {
    if (!items.length) return;
    const csv = buildDownloadReportCsv(items, sessionPhotos);
    download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'relatorio_download_sig.csv');
    notify(`Relatório de download exportado (${items.length} ${items.length === 1 ? 'item' : 'itens'})!`, 'success');
  });

  dom.baseZipInput.addEventListener('change', () => {
    const file = dom.baseZipInput.files?.[0] || null;
    baseZipFile = file;
    if (file) {
      dom.baseZipName.textContent = `Base: ${file.name}`;
      dom.baseZipTag.classList.remove('hidden');
      notify(`ZIP base selecionado para mesclagem: ${file.name}`, 'info');
    } else {
      dom.baseZipTag.classList.add('hidden');
    }
    render();
  });

  dom.baseZipClear.addEventListener('click', () => {
    baseZipFile = null;
    dom.baseZipInput.value = '';
    dom.baseZipTag.classList.add('hidden');
    render();
  });

  dom.btnExportZip.addEventListener('click', async () => {
    if (isSearchingBatch) {
      notify('Aguarde a operação em andamento terminar.', 'info');
      return;
    }
    const ready = items.filter(
      (it) => ['ok', 'check'].includes(it.photoStatus) && (sessionPhotos.has(it.id) || Boolean(it.photoUrl))
    );
    if (!ready.length && !baseZipFile) {
      notify('Nenhuma foto pronta para gerar o ZIP.', 'warning');
      return;
    }
    isSearchingBatch = true;
    dom.btnExportZip.disabled = true;
    dom.progressWrap.classList.remove('hidden');
    dom.progressLabel.textContent = 'Preparando ZIP de fotos...';
    dom.progressFill.style.width = '0%';
    dom.progressPct.textContent = '0%';
    try {
      const token = typeof getAccessToken === 'function' ? getAccessToken() : null;
      const result = await exportFichaPhotosZip(items, sessionPhotos, {
        resizeEnabled: Boolean(dom.zipResize.checked),
        enhanceHd: Boolean(dom.zipEnhanceHd.checked),
        preferNew: true,
        width: 800,
        height: 600,
        padMargin: 8,
        baseZipFile,
        includeCheck: true,
        accessToken: token,
        onProgress: (done, total, it) => {
          const pct = Math.round((done / Math.max(1, total)) * 100);
          dom.progressLabel.textContent = `Padronizando (${done}/${total}): ${it.codSig || it.gtin || 'foto'}`;
          dom.progressFill.style.width = `${pct}%`;
          dom.progressPct.textContent = `${pct}%`;
        },
      });
      if (result.totalCount === 0) {
        notify('Não foi possível empacotar nenhuma foto no ZIP.', 'warning');
        return;
      }
      const stamp = new Date().toISOString().slice(0, 10);
      const zipName = baseZipFile ? 'imagens-completo-por-sig.zip' : `fotos-ficha-sig-${stamp}.zip`;
      download(result.blob, zipName);
      const replacedNote = result.replacedCount ? ` (${result.replacedCount} substituídas)` : '';
      const summary = result.baseCount || result.replacedCount
        ? `ZIP consolidado gerado: ${result.baseCount} mantidas da base + ${result.addedCount} novas${replacedNote} = ${result.totalCount} fotos!`
        : `ZIP gerado com ${result.addedCount} ${result.addedCount === 1 ? 'foto' : 'fotos'}!`;
      notify(result.failedCount ? `${summary} (${result.failedCount} falharam)` : summary, 'success');
    } catch (err) {
      notify(err?.message || 'Erro ao gerar ZIP de fotos.', 'warning');
    } finally {
      isSearchingBatch = false;
      render();
      setTimeout(() => dom.progressWrap.classList.add('hidden'), 1500);
    }
  });

  dom.btnClear.addEventListener('click', async () => {
    if (!items.length) return;
    if (!confirm('Limpar todos os itens da Ficha E-commerce?')) return;
    clearAllSessionPhotos();
    items = [];
    if (storage) await storage.clearItems();
    render();
    notify('Lote da Ficha E-commerce limpo.', 'info');
  });

  dom.list.addEventListener('keydown', e => {
    if (e.target.matches('[data-action="photo-dropzone"]') && ['Enter', ' '].includes(e.key)) {
      e.preventDefault();
      e.target.click();
    }
  });

  // Delegação de eventos nos cards
  dom.list.addEventListener('click', async (e) => {
    const card = e.target.closest('.ficha-card');
    if (!card) return;
    const item = items.find((it) => it.id === card.dataset.id);
    if (!item) return;

    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    if (action === 'apply-erp') {
      const raw = card.querySelector('[data-role="erp-input"]').value.trim();
      if (!raw) return notify('Informe a descrição do produto.', 'warning');
      item.erpDescription = raw;
      const fields = generateInitialFields(raw, '', erpLimit, item.grounding);
      applyFieldsToItem(item, fields, erpLimit);
      item.aiConflictAlert = '';
      await saveItem(item);
      render();
    } else if (action === 'toggle-lock') {
      const field = actionEl.dataset.lock;
      item.lockedFields ??= {};
      item.lockedFields[field] = !item.lockedFields[field];
      updateLock(actionEl, item.lockedFields[field]);
      await saveItem(item);
    } else if (action === 'remove') {
      setSessionPhoto(item.id, null);
      webResults.delete(item.id);
      items = items.filter((it) => it.id !== item.id);
      if (storage) await storage.deleteItem(item.id);
      render();
    } else if (action === 'copy') {
      const field = actionEl.dataset.copy;
      const labels = {
        ecommerceName: 'Nome E-commerce',
        erpShortName: 'Descrição de Cupom',
        category: 'Categoria',
        linearDescription: 'Descrição Linear',
      };
      await copyText(item[field], labels[field] || field);
    } else if (action === 'search-web') {
      const accessToken = getAccessToken?.();
      if (!accessToken) return notify('Entre na sua conta para pesquisar na web.', 'warning');
      if (webResults.get(item.id)?.pending) return;
      webResults.set(item.id, { pending: true, message: 'Pesquisando na web…' });
      render();
      try {
        const links = await searchWebForItem(item, { accessToken });
        if (items.includes(item)) webResults.set(item.id, { links,
          message: links.length ? 'Resultados da web para conferir' : 'Nenhuma página encontrada.' });
      } catch (error) {
        if (items.includes(item)) webResults.set(item.id, { message: error.message });
      }
      render();
    } else if (action === 'search-data') {
      await searchDataForSingle(item);
    } else if (action === 'search-photo') {
      await searchPhotoForSingle(item);
    } else if (action === 'enrich-ai') {
      await enrichItemsWithAiFlow([item]);
    } else if (action === 'confirm-photo' && item.photoStatus === 'check') {
      item.photoManual = true;
      item.photoStatus = 'ok';
      item.photoCompatLabel = 'Foto confirmada manualmente';
      await saveItem(item);
      render();
    } else if (action === 'next-angle') {
      const total = item.photoCandidates?.length || 0;
      if (total <= 1) return;
      for (let step = 1; step <= total; step++) {
        const nextIdx = ((item.photoCandidateIndex || 0) + step) % total;
        const url = item.photoCandidates[nextIdx];
        const res = await fetchAndValidateImage(url);
        if (res.ok && res.blob) {
          const fname = buildTargetPhotoFilename(item, res.blob.type || 'image/jpeg');
          setSessionPhoto(item.id, new File([res.blob], fname, { type: res.blob.type || 'image/jpeg' }));
          item.photoManual = true;
          if (item.photoStatus === 'searching') item.photoStatus = 'check';
          item.photoCandidateIndex = nextIdx;
          item.photoDarkBackground = Boolean(res.darkBackground);
          item.photoUrl = url;
          item.photoWidth = res.width || item.photoWidth;
          item.photoHeight = res.height || item.photoHeight;
          await saveItem(item);
          render();
          notify(`Ângulo ${nextIdx + 1}/${total} aplicado!`, 'info');
          break;
        }
      }
    } else if (action === 'apply-url') {
      const input = card.querySelector('input[data-field="manualUrl"]');
      const url = input?.value?.trim();
      if (!url) {
        notify('Cole a URL da imagem ou página do produto primeiro.', 'warning');
        return;
      }
      try {
        const token = typeof getAccessToken === 'function' ? getAccessToken() : null;
        const res = await loadPhotoFromManualUrl(item, url, { accessToken: token });
        item.photoManual = true;
        item.photoCandidates = [];
        item.photoStatus = res.photoStatus;
        item.photoSource = res.photoSource;
        item.photoDarkBackground = false;
        item.photoTitle = res.photoTitle;
        item.photoUrl = res.photoUrl;
        item.photoPageUrl = res.photoPageUrl || '';
        item.photoWidth = res.photoWidth;
        item.photoHeight = res.photoHeight;
        if (res.file && (!item.photoWidth || !item.photoHeight)) {
          await setPhotoDimensions(item, res.file);
        }
        item.photoCompatLabel = res.photoCompatLabel;
        item.photoCompatDetails = res.photoCompatDetails;
        setSessionPhoto(item.id, res.file);
        await saveItem(item);
        render();
        notify('Imagem carregada pela URL!', 'success');
      } catch (err) {
        notify(err?.message || 'Erro ao carregar imagem da URL.', 'warning');
      }
    } else if (action === 'photo-dropzone') {
      const fileInput = card.querySelector('input[data-action="photo-file-input"]');
      if (fileInput && e.target !== fileInput) fileInput.click();
    } else if (action === 'send-editor') {
      await sendItemToEditor(item, true);
    }
  });

  // Edição inline dos campos de texto e categoria + contador ao vivo
  dom.list.addEventListener('input', async (e) => {
    const fieldEl = e.target.closest('[data-field]');
    if (!fieldEl || fieldEl.dataset.field === 'manualUrl') return;
    const card = e.target.closest('.ficha-card');
    if (!card) return;
    const item = items.find((it) => it.id === card.dataset.id);
    if (!item) return;

    const field = fieldEl.dataset.field;
    item[field] = fieldEl.value;
    if (!item.lockedFields) item.lockedFields = {};
    item.lockedFields[field] = true;
    updateLock(fieldEl.closest('.ficha-field').querySelector('[data-lock]'), true);

    if (field === 'erpShortName') {
      const len = fieldEl.value.length;
      const counter = card.querySelector('[data-role="erp-counter"]');
      if (counter) {
        counter.textContent = `${len}/${erpLimit}`;
        counter.classList.toggle('over', len > erpLimit);
      }
      fieldEl.classList.toggle('input-over-limit', len > erpLimit);
    }

    if (field === 'manufacturer') {
      const wms = classifyWmsRule(item.erpDescription, item.manufacturer);
      item.wmsRule = wms.rule;
      item.wmsTone = wms.tone;
      item.wmsReason = wms.reason;
    }

    await saveItem(item);
  });

  dom.list.addEventListener('change', async (e) => {
    // Upload local no card
    if (e.target.matches('input[data-action="photo-file-input"]')) {
      const card = e.target.closest('.ficha-card');
      const item = items.find((it) => it.id === card?.dataset.id);
      const rawFile = e.target.files?.[0];
      if (!item || !rawFile) return;
      const res = wrapManualFileForItem(item, rawFile);
      item.photoManual = true;
      item.photoCandidates = [];
      item.photoStatus = res.photoStatus;
      item.photoSource = res.photoSource;
      item.photoDarkBackground = false;
      item.photoTitle = res.photoTitle;
      item.photoUrl = '';
      item.photoPageUrl = '';
      item.photoCompatLabel = res.photoCompatLabel;
      item.photoCompatDetails = [];
      await setPhotoDimensions(item, res.file);
      setSessionPhoto(item.id, res.file);
      await saveItem(item);
      render();
      notify(`Foto local aplicada para ${item.codSig || item.gtin}!`, 'success');
      return;
    }
    // Select categoria
    if (e.target.matches('select[data-field="category"]')) {
      const card = e.target.closest('.ficha-card');
      const item = items.find((it) => it.id === card?.dataset.id);
      if (!item) return;
      item.category = e.target.value;
      if (!item.lockedFields) item.lockedFields = {};
      item.lockedFields.category = true;
      await saveItem(item);
      render();
    }
  });

  // Drag & Drop de foto direto no card
  dom.list.addEventListener('dragover', (e) => {
    const dz = e.target.closest('[data-action="photo-dropzone"]');
    if (!dz) return;
    e.preventDefault();
    dz.classList.add('dragover');
  });

  dom.list.addEventListener('dragleave', (e) => {
    const dz = e.target.closest('[data-action="photo-dropzone"]');
    if (dz) dz.classList.remove('dragover');
  });

  dom.list.addEventListener('drop', async (e) => {
    const dz = e.target.closest('[data-action="photo-dropzone"]');
    if (!dz) return;
    e.preventDefault();
    dz.classList.remove('dragover');
    const card = dz.closest('.ficha-card');
    const item = items.find((it) => it.id === card?.dataset.id);
    const rawFile = e.dataTransfer?.files?.[0];
    if (!item || !rawFile || !rawFile.type.startsWith('image/')) return;
    const res = wrapManualFileForItem(item, rawFile);
    item.photoManual = true;
    item.photoCandidates = [];
    item.photoStatus = res.photoStatus;
    item.photoSource = res.photoSource;
    item.photoDarkBackground = false;
    item.photoTitle = res.photoTitle;
    item.photoUrl = '';
    item.photoCompatLabel = res.photoCompatLabel;
    item.photoCompatDetails = [];
    await setPhotoDimensions(item, res.file);
    setSessionPhoto(item.id, res.file);
    await saveItem(item);
    render();
    notify(`Foto aplicada por arrastar/soltar para ${item.codSig || item.gtin}!`, 'success');
  });

  // Colar imagem da área de transferência (Ctrl+V) direto no card focado
  dom.list.addEventListener('paste', async (e) => {
    const card = e.target.closest('.ficha-card');
    if (!card) return;
    const item = items.find((it) => it.id === card.dataset.id);
    if (!item) return;

    const clipItems = Array.from(e.clipboardData?.items || []);
    const imgClip = clipItems.find((ci) => ci.type && ci.type.startsWith('image/'));
    if (!imgClip) return;

    e.preventDefault();
    const rawFile = imgClip.getAsFile();
    if (!rawFile) return;
    const res = wrapManualFileForItem(item, rawFile);
    item.photoManual = true;
    item.photoCandidates = [];
    item.photoStatus = res.photoStatus;
    item.photoSource = 'Ctrl+V';
    item.photoDarkBackground = false;
    item.photoTitle = 'Imagem colada';
    item.photoUrl = '';
    item.photoCompatLabel = 'Foto colada (Ctrl+V)';
    item.photoCompatDetails = [];
    await setPhotoDimensions(item, res.file);
    setSessionPhoto(item.id, res.file);
    await saveItem(item);
    render();
    notify(`Imagem colada (Ctrl+V) para ${item.codSig || item.gtin}!`, 'success');
  });

  // Inicialização assíncrona do IndexedDB isolado EditorImagensFicha
  (async () => {
    storage = await createFichaStorage();
    erpLimit = await storage.getSetting('erpLimit', DEFAULT_ERP_NAME_LIMIT);
    dom.erpLimitInput.value = String(erpLimit);
    items = await storage.listItems();
    const recoverable = items.filter(it => it.gtin && !it.erpDescription);
    await recoverCatalogFields(recoverable);
    render();
    if (recoverable.length) await storage.putMany(recoverable);
  })();

  return { refresh: render };
}
