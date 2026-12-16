# Etapa 1 — Registro de Baseline e Preservação do Núcleo

## 1. Estado Inicial Registrado
- **Branch base:** `main` (inalterada no commit `80be796`)
- **Branch de trabalho:** `feature/supabase-product-catalog`
- **Decisão arquitetural aprovada:** GitHub Pages + PWA offline (ES Modules nativos, sem necessidade de abertura direta por `file://`).
- **Escopo desta etapa:** Extração do núcleo sem alterar algoritmos, sem remover funcionalidades e sem iniciar integração com Supabase.

## 2. Estrutura Modular Extraída

| Arquivo | Responsabilidade | Alteração de Algoritmo |
| :--- | :--- | :--- |
| [index.html](../index.html) | Marcação HTML limpa carregando `./src/styles.css` e `./src/app.js` (`type="module"`) | Nenhuma |
| [src/styles.css](../src/styles.css) | Folha de estilos completa extraída 1:1 do `index.html` original | Nenhuma |
| [src/app.js](../src/app.js) | Controlador de interface, eventos DOM, modal de prévia, toasts e exportação | Nenhuma |
| [src/core/rules.js](../src/core/rules.js) | Normalização (`cleanText`), parser De→Para (`parseCombinedLine`, `parseSideBySideText`, smart paste), matching (`computeMatchWithRules`) e detecção de colunas invertidas | Nenhuma |
| [src/core/image-processor.js](../src/core/image-processor.js) | Cálculo de dimensões (`fit`, `pad`, `cover`, `stretch`, `percent`, `noUpscale`), `resolveMimeType`, `renderToCanvas` e `processImageToBytes` (com fast-path lossless) | Nenhuma |
| [src/core/zip-builder.js](../src/core/zip-builder.js) | `crc32`, `buildZipBlob` (método STORE = 0, UTF-8 flag `0x0800`) e `deduplicateName` | Nenhuma |
| [src/core/csv-exporter.js](../src/core/csv-exporter.js) | `buildCsvReport` (UTF-8 com BOM `\uFEFF`, separador `;`, escape `""`), `formatBytes` e `escapeHtml` | Nenhuma |

## 3. Resultados dos Testes de Regressão

Executados via `node --test`:

1. **Antes da extração (commit `00d7e80`, sobre `index.html` monolítico):**
   - `tests/baseline-monolith.test.mjs` → **13/13 testes aprovados** (0 falhas).
2. **Depois da extração (sobre `src/core/*` + `src/app.js` + `index.html`):**
   - `tests/regression.test.mjs` → **18/18 testes aprovados** (os mesmos 13 casos do baseline + 5 casos adicionais de helpers, CSV e contrato de IDs DOM).
   - Checagem de sintaxe ES Module (`node --check`) em todos os arquivos `.js` → **aprovada**.
   - Validação de ZIP gerado por `src/core/zip-builder.js` via `System.IO.Compression.ZipFile` (Windows/.NET) → **aprovada**.

## 4. Como Executar os Testes Localmente

```powershell
node --test tests/regression.test.mjs
```
