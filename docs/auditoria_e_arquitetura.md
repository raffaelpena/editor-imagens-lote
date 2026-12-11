# Auditoria Técnica e Plano Arquitetural — Editor de Imagens em Lote + Catálogo GTIN & SIG 2000

> [!IMPORTANT]
> **Status:** Auditoria concluída sem modificações no repositório (`main` permanece limpa no commit `80be796`). Aguardando sua autorização para criar a branch `feature/supabase-product-catalog` e iniciar a **Etapa 1**.

---

## 1. Arquitetura Atual

O repositório encontra-se na branch `main` (commit `80be796`, working tree limpo), publicado via GitHub Pages em `https://raffaelpena.github.io/editor-imagens-lote/`.

### Inventário de Arquivos
| Arquivo | Tamanho | Linhas | Papel Atual |
| :--- | ---: | ---: | :--- |
| [index.html](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html) | 88 KB | 2.561 | Aplicação monolítica single-file (CSS `L7–L965`, HTML `L967–L1310`, JS em IIFE `L1311–L2559`) |
| [README.md](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/README.md) | 1,3 KB | 19 | Documentação resumida e link do GitHub Pages |

### Características Técnicas Atuais
- **Dependências externas:** Zero (`0` pacotes npm, `0` CDNs, `0` etapa de build).
- **Execução:** 100% client-side no navegador; funciona tanto via HTTPS (GitHub Pages) quanto offline.
- **Persistência:** Nenhuma — todo o estado reside em memória no objeto `state` ([index.html](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html#L1316-L1325)) e é descartado ao recarregar a página.

### Mapa de Camadas e Fluxo de Dados Atual

```mermaid
flowchart TD
    UI["Interface DOM (3 Cards + Modal + Toasts)"]
    STATE["Estado em Memoria (state: rules, images, filter, search)"]
    PARSE["Parsing e Matching (cleanText, parseCombinedLine, computeMatchWithRules)"]
    CANVAS["Motor Canvas (computeTargetDimensions, renderToCanvas, processImageToBytes)"]
    EXPORT["Exportacao (crc32, buildZipBlob, CSV BOM, download individual)"]

    UI -->|"colar lista / selecionar arquivos"| PARSE
    UI -->|"configuracoes de resolucao"| CANVAS
    PARSE --> STATE
    STATE -->|"renderImages()"| UI
    UI -->|"Exportar ZIP / Individual"| CANVAS
    CANVAS -->|"Uint8Array"| EXPORT
    STATE -->|"Relatorio CSV"| EXPORT
```

### Mapeamento Detalhado de Estado e Funções em [index.html](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html)

| Bloco | Linhas | Principais Símbolos |
| :--- | :--- | :--- |
| Estado em memória | [L1316–L1325](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html#L1316-L1325) | `state = { inputMode, rules, images, filter, search, previewItemId }`, `nextId` |
| Referências DOM | [L1330–L1403](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html#L1330-L1403) | Objeto `el` com 60+ elementos ligados por ID |
| Parsing de regras | [L1423–L1683](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html#L1423-L1683) | `IMAGE_EXT_RE`, `cleanText`, `splitFilename`, `splitRuleName`, `sanitizeFilenamePart`, `parseCombinedLine`, `parseRulesFromSideBySide`, `parseRulesFromCombined`, smart paste (`L1574`), `swapColumns` |
| Matching de nomes | [L1688–L1774](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html#L1688-L1774) | `getTargetExt`, `computeMatchWithRules`, `computeMatch` |
| Processamento Canvas | [L1779–L1914](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html#L1779-L1914) | `getResizeConfig`, `computeTargetDimensions`, `resolveMimeType`, `loadImageElement`, `renderToCanvas`, `processImageToBytes` |
| Gerador ZIP puro JS | [L1919–L2024](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html#L1919-L2024) | `crcTable`, `crc32`, `buildZipBlob` (método STORE = 0, flag UTF-8 `0x0800`) |
| Upload e filtros | [L2029–L2203](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html#L2029-L2203) | `addFiles` (drag & drop, arquivos e `webkitdirectory`), filtros `all`/`matched`/`unmatched`, busca |
| Renderização e prévia | [L2226–L2434](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html#L2226-L2434) | `renderImages`, `swapSuggestionBanner`, edição inline (`customName`), `openPreviewModal` |
| Exportação | [L2439–L2553](file:///C:/Users/User/.gemini/antigravity/scratch/editor-imagens-lote/index.html#L2439-L2553) | `triggerBlobDownload`, `downloadSingleImage`, `deduplicateName`, handler ZIP com barra de progresso, handler CSV |

---

## 2. Funcionalidades Existentes

1. **Lista `De → Para` flexível**:
   - Dois modos sincronizados: **Lado a Lado** (duas caixas com rolagem sincronizada) e **Colar do Excel**.
   - Auto-detecção inteligente no evento `paste` da caixa esquerda: ao colar 2 colunas do Excel, separa automaticamente entre esquerda e direita.
   - Suporte a separadores Tab, espaços múltiplos, `;`, `,`, `->`, `=>`, `=`.
   - Botões de **Inverter colunas (`De ↔ Para`)**, **Exemplo** (20 pares GTIN/SIG) e **Limpar**.
   - Contadores de regras prontas, linhas incompletas e chaves repetidas.
2. **Correspondência inteligente de arquivos**:
   - Limpeza de espaços extras (ex.: `004636-1 .jpg`) e caracteres invisíveis (`\u200B-\u200D\uFEFF`, `\u00A0`).
   - Nomes sem extensão na lista sempre casam com qualquer extensão de imagem, mesmo com `optIgnoreExt` desmarcado.
   - Proteção para códigos com ponto que não são extensão (ex.: `004.636-1`) via `IMAGE_EXT_RE`.
   - Correspondência parcial opcional (`optPartialMatch`) priorizando chaves mais longas.
   - Banner automático sugerindo inversão de colunas quando `0` imagens casam com a coluna da esquerda mas casam com a da direita.
   - Edição manual direta do nome de saída em cada linha (`customName`) e filtro para exportar apenas imagens encontradas (`optOnlyMatched`).
3. **Redimensionamento e conversão de formato**:
   - Liga/desliga global do redimensionamento (`optEnableResize`).
   - 6 presets rápidos (`500×500`, `800×800`, `1000×1000`, `1200×1200`, `1920×1080`, `50%`).
   - 5 modos: `fit` (manter proporção), `pad` (tamanho exato com fundo colorido ou transparente + margem interna `%`), `cover` (recorte central), `stretch` (esticar) e `percent` (escala `%`).
   - Opção `noUpscale` (não ampliar imagens menores).
   - Conversão para `original`, `image/jpeg`, `image/png` ou `image/webp` com controle de qualidade (`30–100%`).
   - **Fast-path lossless**: quando redimensionamento está desligado e formato é `original`, copia os bytes originais sem reencodar no Canvas.
4. **Upload, Prévia e Exportação**:
   - Drag & drop, seleção múltipla de arquivos e seleção de pasta inteira (`webkitdirectory`).
   - Filtros (`Todas`, `Renomeadas`, `Sem regra`) e busca por nome.
   - Modal de prévia renderizado no Canvas com dimensões e formato finais.
   - Download individual, **ZIP em lote** (com deduplicação automática `_2`, `_3` e barra de progresso) e **Relatório CSV** (UTF-8 com BOM `\uFEFF`, separador `;`, pronto para Excel em pt-BR).

---

## 3. Pontos que Precisam ser Preservados

> [!NOTE]
> O editor em lote continua sendo o fluxo principal da aplicação. Nenhuma etapa futura pode degradar a velocidade ou adicionar fricção (como tela de login obrigatória) ao uso diário.

| Item Crítico | Requisito de Preservação |
| :--- | :--- |
| **Motor de imagem (`Canvas`)** | Preservar intactos `computeTargetDimensions`, `renderToCanvas`, `resolveMimeType` e `processImageToBytes` (incluindo `imageSmoothingQuality = 'high'` e o fast-path sem recompressão). |
| **Gerador ZIP puro JS** | Manter `crc32` e `buildZipBlob` (STORE=0 + flag UTF-8 `0x0800`). Não substituir por biblioteca externa pesada sem comprovação técnica; imagens JPG/PNG/WebP já são comprimidas. |
| **Motor de regras e matching** | Preservar `cleanText`, `splitFilename`, `splitRuleName`, `parseCombinedLine`, `computeMatchWithRules`, smart paste do Excel e `swapSuggestionBanner`. |
| **Zero-login e offline imediato** | Abrir o site deve carregar diretamente no **Editor em Lote**, pronto para arrastar imagens, colar listas e baixar ZIP sem exigir login nem internet. |
| **Empacotamento para GitHub Pages** | Manter deploy estático simples no GitHub Pages (HTML + ES Modules nativos em `src/`), sem servidor Node em produção. |

### Decisão Arquitetural de Modularização
Atualmente todo o código está em um único `index.html`. Para evoluir com segurança nas 7 etapas sem transformar o arquivo em um monolito incontrolável de 6.000+ linhas, propõe-se extrair gradualmente módulos ES nativos (`<script type="module">`) em `src/`:
- `src/core/rules.js` (extraído 1:1 do `index.html` atual — funções puras)
- `src/core/image-processor.js` (Canvas + dimensões — extraído 1:1)
- `src/core/zip-builder.js` (CRC32 + ZIP STORE — extraído 1:1)
- `src/core/csv-exporter.js`
- `src/storage/idb.js` (IndexedDB local-first)
- `src/catalog/` (modelo GTIN/SIG, busca, validação, importador)
- `src/cloud/` (cliente Supabase, auth, storage, sync outbox)
- `src/ui/` (views organizadas nas 7 áreas)

> [!TIP]
> **Observação sobre `file://` vs GitHub Pages:** `<script type="module">` funciona nativamente no GitHub Pages (`https://`) e em `http://localhost`, mas navegadores bloqueiam ES Modules via protocolo `file://` por política de CORS. Para continuar funcionando offline no computador local, incluiremos um **Service Worker (PWA)** para que o site do GitHub Pages abra 100% offline mesmo sem internet (instalável no Windows como aplicativo), e opcionalmente um script simples para gerar bundle standalone caso você queira continuar abrindo por duplo clique via `file://`.

---

## 4. Estrutura Proposta para GTIN e SIG 2000

### Princípios de Modelagem
1. **Sempre texto (`TEXT` / `string`), nunca número:** preserva zeros à esquerda (`004636-1`, `07891242457058`) e hífens/letras sem risco de conversão para notação científica.
2. **Não assumir equivalência 1:1 nem unicidade global:**
   - Um mesmo **GTIN** pode possuir referências SIG 2000 distintas em fornecedores ou embalagens diferentes.
   - Uma mesma **referência SIG 2000** (ex.: `1020`) pode existir em dois fornecedores diferentes representando produtos distintos.
   - Um mesmo **produto** pode possuir múltiplas imagens (original, processadas, ângulos diferentes) e versões históricas.
3. **Estrutura de códigos:**
   - Campos principais no registro do produto (`primary_gtin`, `primary_sig_code`, `name`, `supplier`) para consulta rápida e UX simples.
   - Tabela complementar de códigos/aliases (`product_codes`) para vincular GTINs adicionais (ex.: caixa/display) ou referências SIG extras por fornecedor ao mesmo produto.

### Validação de Códigos e Duplicidade
- **GTIN:** limpar espaços/invisíveis; validar comprimento (8, 12, 13 ou 14 dígitos) e **dígito verificador GS1 (Módulo 10)**. Caso o dígito verificador seja inválido ou fora do padrão, exibir alerta claro (permitindo corrigir ou confirmar explicitamente como código interno/exceção).
- **SIG 2000:** armazenar valor exato (`sig_code`) + forma normalizada (`sig_code_norm = trim + lower`) para busca consistente.
- **Detecção de duplicidade e conflitos:**
  - Antes de salvar no catálogo (ou importar planilha), verificar dentro do mesmo `workspace_id` se já existe produto com o mesmo `gtin` ou mesmo `(sig_code_norm, supplier_norm)`.
  - Se houver conflito, abrir modal explícito com 3 opções: **Abrir produto existente**, **Vincular imagem/código ao existente**, ou **Criar novo registro separado (confirmando duplicidade intencional)**.

### Integração com o Editor em Lote (Padrões de Nomenclatura)
O editor manterá o modo atual (`Lista De → Para`) como padrão imediato e adicionará o modo **Usar Catálogo GTIN / SIG**:

| Padrão | Exemplo de Saída |
| :--- | :--- |
| Clássico (`De → Para`) | `004636-1.jpg` (inalterado) |
| Pelo GTIN | `7891234567890.jpg` |
| Pela Referência SIG 2000 | `004636-1.jpg` |
| GTIN + SIG | `7891234567890_004636-1.jpg` |
| SIG + GTIN | `004636-1_7891234567890.jpg` |
| Template Personalizado | `{gtin}_{sig}_{seq}` ou `{fornecedor}_{sig}` |

**Regra anti-ambiguidade obrigatória:** ao tentar associar automaticamente uma imagem carregada a um produto do catálogo (buscando pelo nome do arquivo contra GTIN e SIG):
- `1` correspondência exata → associação automática (badge verde).
- `> 1` correspondências (ambíguo) → **não associa automaticamente**; exibe badge vermelho `Ambíguo (N produtos)` com seletor manual para o usuário decidir.
- `0` correspondências → mantém nome original e oferece botão rápido `+ Cadastrar no catálogo`.

---

## 5. Modelo de Banco de Dados (Supabase PostgreSQL)

O modelo usa o conceito unificado de **`workspaces`** (`kind = 'personal'` para o espaço individual de cada usuário e `kind = 'team'` para espaços compartilhados). Isso garante isolamento total por padrão e compartilhamento estritamente explícito.

```mermaid
erDiagram
    PROFILES ||--o{ WORKSPACE_MEMBERS : participates
    WORKSPACES ||--o{ WORKSPACE_MEMBERS : has
    WORKSPACES ||--o{ PROJECTS : owns
    WORKSPACES ||--o{ PRODUCTS : owns
    PRODUCTS ||--o{ PRODUCT_CODES : has
    PRODUCTS ||--o{ PRODUCT_ASSETS : has
    PROJECTS ||--o{ PRODUCT_ASSETS : references
    PROJECTS ||--o{ PROCESSING_REPORTS : generates
    WORKSPACES ||--o{ AUDIT_LOGS : records

    PROFILES {
        uuid id PK
        text email
        text display_name
        timestamptz created_at
    }
    WORKSPACES {
        uuid id PK
        text name
        text kind
        uuid owner_id FK
        timestamptz created_at
    }
    WORKSPACE_MEMBERS {
        uuid workspace_id PK
        uuid user_id PK
        text role
        uuid invited_by
        timestamptz joined_at
    }
    PRODUCTS {
        uuid id PK
        uuid workspace_id FK
        text primary_gtin
        text primary_sig_code
        text name
        text supplier
        text notes
        int version
        uuid created_by
        timestamptz created_at
        timestamptz updated_at
        timestamptz deleted_at
    }
    PRODUCT_CODES {
        uuid id PK
        uuid workspace_id FK
        uuid product_id FK
        text code_type
        text code_value
        text supplier
        boolean is_primary
        timestamptz created_at
    }
    PRODUCT_ASSETS {
        uuid id PK
        uuid workspace_id FK
        uuid product_id FK
        uuid project_id FK
        text asset_role
        uuid parent_asset_id FK
        int version_number
        text file_name
        text mime_type
        int width
        int height
        bigint size_bytes
        text sha256_hash
        text storage_path
        uuid created_by
        timestamptz created_at
        timestamptz deleted_at
    }
    PROJECTS {
        uuid id PK
        uuid workspace_id FK
        text name
        text description
        text naming_template
        jsonb resize_config
        jsonb rules_json
        int version
        uuid created_by
        timestamptz updated_at
        timestamptz deleted_at
    }
    PROCESSING_REPORTS {
        uuid id PK
        uuid workspace_id FK
        uuid project_id FK
        int item_count
        jsonb summary_json
        text csv_storage_path
        uuid created_by
        timestamptz created_at
    }
    AUDIT_LOGS {
        uuid id PK
        uuid workspace_id FK
        uuid actor_id
        text entity_type
        uuid entity_id
        text action
        jsonb diff_json
        timestamptz created_at
    }
```

### Índices e Constraints Essenciais
- **Códigos como `TEXT`**: `primary_gtin TEXT`, `primary_sig_code TEXT`, `code_value TEXT`.
- **Busca rápida**:
  - B-Tree em `(workspace_id, primary_gtin)` e `(workspace_id, lower(primary_sig_code))`.
  - B-Tree em `product_codes (workspace_id, code_type, lower(code_value))`.
  - Extensão `pg_trgm` + índices GIN em `products (name gin_trgm_ops)` e `products (supplier gin_trgm_ops)` para pesquisa parcial fluida.
- **Unicidade segura (sem quebrar exceções reais)**:
  - Índice único em `product_codes (workspace_id, product_id, code_type, lower(code_value))` evitando o mesmo código duplicado *no mesmo produto*.
  - Conflitos entre produtos distintos são sinalizados por consulta de validação (e não bloqueio global cego entre GTIN e SIG), permitindo tratar fornecedores diferentes com mesma referência.
- **Sincronização e Conflitos**:
  - `version INT NOT NULL DEFAULT 1` (incrementado por trigger `BEFORE UPDATE`) + `updated_at TIMESTAMPTZ` + soft delete `deleted_at TIMESTAMPTZ` para sync delta confiável.
- **Segurança no Backend (RLS)**:
  - `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` em **todas** as tabelas.
  - Funções `SECURITY DEFINER` com `SET search_path = ''`:
    - `public.is_workspace_member(ws_id uuid) RETURNS boolean`
    - `public.has_workspace_role(ws_id uuid, allowed_roles text[]) RETURNS boolean`
  - Políticas:
    - `SELECT`: qualquer membro do `workspace_id`.
    - `INSERT` / `UPDATE`: apenas `owner`, `admin`, `editor`.
    - `DELETE` (ou gestão de membros): apenas `owner` e `admin`.
    - Espaço pessoal criado automaticamente via trigger em `auth.users` (ou RPC controlada), garantindo que nenhum usuário acesse o espaço pessoal de outro.

---

## 6. Estratégia de Armazenamento (Local + Supabase Storage)

### Bucket Privado e Estrutura de Caminhos
- **Bucket único privado:** `product-media` (`public = false` obrigatório).
- **Hierarquia determinística** (primeiro diretório = `workspace_id` para validação direta por RLS em `storage.objects`):
  - Originais: `{workspace_id}/products/{product_id}/original/{asset_id}_{sha8}.{ext}`
  - Processadas: `{workspace_id}/products/{product_id}/processed/{asset_id}_v{n}.{ext}`
  - Miniaturas (WebP ~240px para listagem rápida): `{workspace_id}/products/{product_id}/thumbs/{asset_id}.webp`
  - Relatórios CSV: `{workspace_id}/reports/{project_id}/{report_id}.csv`
- **Acesso às imagens:** exclusivamente via **Signed URLs** temporárias (ex.: 15 minutos) geradas após validação RLS, com cache local no IndexedDB.

### Controle de Envio (Consentimento Explícito)
Nenhuma imagem é enviada automaticamente à nuvem. O usuário controla por preferência persistida:
- `[ ]` Sincronizar metadados do catálogo e projetos (leve, texto/JSON)
- `[ ]` Enviar imagens **originais** para a nuvem
- `[ ]` Enviar imagens **processadas** para a nuvem
- `[ ]` Manter **versões anteriores** na nuvem
- `[ ]` Salvar **relatórios CSV** de processamento

### Controle de Tamanho, Integridade e Recuperação
- **Validação pré-upload:** verificação de assinatura binária (magic bytes JPEG/PNG/WebP/GIF/BMP), rejeição de tipos não permitidos e limite configurável (ex.: 15 MB por arquivo).
- **Deduplicação por conteúdo:** cálculo de hash **SHA-256** (`crypto.subtle.digest`) antes do upload; se o mesmo hash já existir no workspace/produto, evita reenvio redundante.
- **Resiliência de upload:** fila persistente com até 2 uploads concorrentes em background, retry com backoff exponencial (`2s → 4s → 8s → 30s`), preservação do blob no IndexedDB até confirmação (`synced`) e ação manual "Tentar novamente" em caso de erro de rede/cota.

---

## 7. Estratégia de Funcionamento Offline (Local-First)

```mermaid
flowchart LR
    USER["Usuario (Editor / Catalogo)"] --> IDB[("IndexedDB (Fonte Local Primaria)")]
    IDB -->|"Se autenticado e opt-in ativo"| OUTBOX["Fila sync_outbox"]
    OUTBOX -->|"Online + lote Canvas ocioso"| ENGINE["Motor de Sync (Delta Push/Pull)"]
    ENGINE --> SUPA[("Supabase DB + Storage")]
    SUPA -->|"Delta Pull + Check de Versao"| ENGINE
    ENGINE -->|"Sem conflito"| IDB
    ENGINE -->|"Conflito de versao"| MODAL["Resolucao Manual de Conflito"]
```

### Estrutura do IndexedDB (`EditorImagensDB`)
| Object Store | Conteúdo | Índices |
| :--- | :--- | :--- |
| `settings` | Preferências de redimensionamento, padrão de nome, opt-in de nuvem, workspace ativo | `key` |
| `projects` | Projetos salvos (regras, config de resize, template, metadata) | `workspace_id`, `updated_at`, `sync_status` |
| `products` | Catálogo GTIN + SIG 2000 local | `workspace_id`, `primary_gtin`, `primary_sig_code_norm`, `supplier_norm` |
| `product_codes` | Códigos adicionais por produto | `workspace_id`, `product_id`, `code_value_norm` |
| `assets_meta` | Metadados das imagens (dimensões, hash, role, versão, status de sync) | `workspace_id`, `product_id`, `sha256_hash` |
| `assets_blobs` | Binários (`Blob`) e miniaturas separados dos metadados para manter listagens rápidas | `asset_id` |
| `sync_outbox` | Fila de mutações pendentes (`op_id`, `entity`, `action`, `base_version`, `retries`, `last_error`) | `status`, `created_at` |
| `history_local` | Histórico local de lotes processados e relatórios | `workspace_id`, `created_at` |

### Garantias Operacionais Offline
1. **Recuperação após `F5`**: regras atuais, configurações de redimensionamento, projeto aberto e catálogo são recarregados automaticamente do IndexedDB.
2. **Não-interferência no processamento em lote**: flag `isBatchProcessing` pausa automaticamente uploads/pulls da fila de sincronização enquanto o Canvas/ZIP estiver processando um lote, evitando disputa de CPU/memória.
3. **Resolução de conflitos sem perda de dados**: cada update carrega `base_version`. Se o servidor retornar versão maior, o item vai para o estado `conflict` e o usuário escolhe entre *Manter local*, *Aceitar nuvem* ou *Salvar como nova versão*.
4. **Monitoramento de espaço local**: uso de `navigator.storage.estimate()` na aba **Sincronização / Armazenamento**, permitindo liberar cache local de binários já confirmados na nuvem sem apagar metadados nem miniaturas.
5. **Service Worker (PWA)**: cacheia os arquivos estáticos do app no GitHub Pages para que o navegador abra o site mesmo totalmente desconectado.

---

## 8. Riscos Técnicos e de Segurança

| # | Risco | Impacto | Mitigação Planejada |
| :---: | :--- | :--- | :--- |
| 1 | **Exposição da chave `service_role`** | Comprometimento total do banco | Proibido incluir `service_role` no repositório ou frontend. Usar apenas `SUPABASE_URL` e `SUPABASE_ANON_KEY`, delegando toda autorização ao RLS. |
| 2 | **Vazamento entre usuários/equipes (falha de RLS)** | Acesso indevido a imagens/catálogos | RLS obrigatório em 100% das tabelas e em `storage.objects`; testes automatizados com duas contas distintas (Conta A vs Conta B) validando bloqueio real no backend. |
| 3 | **Recursão infinita em políticas de `workspace_members`** | Erro 500 nas queries | Encapsular checagem de vínculo/papel em funções PostgreSQL `SECURITY DEFINER` estáveis com `search_path = ''`. |
| 4 | **Perda de zeros à esquerda em GTIN/SIG** | Códigos corrompidos (`004636-1` → `46361`) | Armazenamento estrito em `TEXT`/`string`; nenhum `Number()` ou `parseInt()` sobre códigos; exportação CSV protegida com aspas e prefixo seguro quando necessário. |
| 5 | **Associação automática errada (ambiguidade)** | Imagem vinculada ao produto errado | Bloqueio estrito quando `matches.length > 1`; exibição de badge de conflito exigindo confirmação humana. |
| 6 | **Consumo excessivo de RAM/cota com lotes grandes** | Travamento do navegador | Blobs separados dos metadados no IndexedDB, revogação rigorosa de `ObjectURL`, processamento sequencial com yield de UI, pausa de sync durante lote e monitoramento de cota. |
| 7 | **XSS / arquivos maliciosos (ex.: SVG com script)** | Execução de código no navegador | Escapar rigorosamente todas as strings (`textContent`/`escapeHtml`), validar magic bytes dos arquivos antes de salvar/subir, bloquear upload de SVG executável no Storage. |
| 8 | **Regressão no editor atual** | Quebra de funções já usadas no dia a dia | Suíte de testes de regressão criada na **Etapa 1** antes de qualquer refatoração; desenvolvimento isolado na branch `feature/supabase-product-catalog`. |
| 9 | **Mistura acidental entre dados pessoais e da equipe** | Vazamento interno de rascunhos | Isolamento explícito por `workspace_id`; barra superior indica sempre o espaço ativo (`Pessoal` vs `Equipe`) e compartilhamento exige ação explícita. |
| 10 | **Acoplamento de credenciais no Git** | Vazamento/configuração engessada | Não inventar credenciais; carregar `SUPABASE_URL` e `SUPABASE_ANON_KEY` via módulo de configuração preenchido apenas com os dados reais fornecidos por você na Etapa 4. |

---

## 9. Plano de Implementação em Etapas

Todas as alterações serão desenvolvidas na branch **`feature/supabase-product-catalog`** (criada a partir de `main`), com commits pequenos, descritivos e separados por etapa — **sem merge na `main` sem testes e sua revisão**.

### Navegação Proposta (Simples e Focada)
Para manter o site rápido e sem cara de ERP, a interface terá uma barra de navegação limpa no topo com acesso direto às 7 áreas, mantendo **Editor em Lote** sempre como aba inicial ativa:
`1. Editor em Lote` · `2. Catálogo` · `3. Busca GTIN/SIG` · `4. Projetos` · `5. Histórico` · `6. Sincronização` · `7. Conta & Equipe`

### Cronograma por Etapa

| Etapa | Escopo Técnico | Entregáveis e Critério de Aceite |
| :--- | :--- | :--- |
| **Etapa 1 — Auditoria e Preservação** | Criar branch `feature/supabase-product-catalog`; extrair módulos puros (`rules`, `image-processor`, `zip-builder`, `csv-exporter`) sem alterar algoritmos; criar suíte automatizada de testes de regressão; registrar baseline. | 100% dos testes de regressão passando; editor funciona idêntico ao `main`. |
| **Etapa 2 — Persistência Local (IndexedDB + PWA)** | Implementar `src/storage/idb.js`, salvar automaticamente rascunho de regras/resolução, criar gestão de **Projetos locais** e **Histórico local**, adicionar Service Worker para uso 100% offline. | Recarregar (`F5`) preserva trabalho; criar/reabrir projetos locais; site funciona offline no DevTools. |
| **Etapa 3 — Catálogo GTIN + SIG 2000** | Implementar cadastro/edição de produtos + aliases de códigos, validação GS1 e duplicidade, busca rápida por GTIN/SIG/nome/fornecedor, importação de planilha, vínculo de imagens (original/processada/versões) e novos padrões de nomenclatura no editor em lote com bloqueio de ambiguidade. | Fluxo completo offline de catálogo + renomeação por `{gtin}`, `{sig}`, `{gtin}_{sig}` sem regressão no modo clássico. |
| **Etapa 4 — Supabase (Auth, PostgreSQL, RLS, Storage)** | Criar migrações SQL versionadas (`supabase/migrations/`), configurar tabelas, índices, triggers, RLS e bucket privado; integrar Supabase Auth opcional na aba **Conta & Equipe** usando URL e Anon Key fornecidas por você. | Login opcional funcionando; modo anônimo local segue 100% operacional; RLS validado no Postgres e Storage. |
| **Etapa 5 — Sincronização Offline/Online** | Implementar `sync_outbox` persistente, hash SHA-256, upload opt-in com retry e barra de status na aba **Sincronização**, pausa automática durante processamento de lote e tela de resolução de conflitos. | Edições offline sincronizam ao reconectar sem travar o editor; conflitos não sobrescrevem silenciosamente. |
| **Etapa 6 — Espaço Individual e Compartilhado** | Criar gestão de equipes, convites, papéis (`owner`, `admin`, `editor`, `viewer`), seletor explícito de workspace e ação de compartilhar/copiar projeto ou produto para uma equipe. | Isolamento estrito entre espaço individual e equipe; pesquisa conjunta de GTIN/SIG funciona na equipe autorizada. |
| **Etapa 7 — Auditoria Final** | Executar suíte completa de regressão, testes offline, testes de isolamento de segurança entre 2 contas distintas, teste de carga (lote de 100+ imagens), documentação final e revisão para merge na `main`. | Relatório final de validação aprovado por você antes do merge. |

---

## 10. Testes Necessários para Comprovar Preservação do Editor Original

Para garantir zero regressão em cada etapa, criaremos uma suíte automatizada (Node.js para lógica pura/ZIP + testes de integração em navegador) cobrindo os cenários abaixo:

### A. Testes Unitários de Regressão (Núcleo Extraído)
1. **Parser de Regras (`rules.js`)**:
   - Separação por Tab (Excel), múltiplos espaços (`7891242810181\t    004650-7`), `;`, `,`, `->`, `=>`, `=`.
   - Limpeza de caracteres invisíveis (`\u200B`, `\uFEFF`, `\u00A0`).
   - Preservação de zeros à esquerda (`004636-1`, `07891242457058`).
   - Detecção de linhas incompletas e chaves duplicadas; inversão `swapColumns`.
2. **Matching de Arquivos (`rules.js`)**:
   - Nome com espaço antes da extensão (`004636-1 .jpg` → `7891242457058.jpg`).
   - Regras sem extensão funcionando com `optIgnoreExt = true` **e** `optIgnoreExt = false`.
   - Regras com extensão explícita (`.png`) respeitando `optIgnoreExt = false`.
   - Códigos com ponto que não são extensão (`004.636-1.jpg` preservando `.636-1`).
   - Match parcial (`7891242457058_frente.jpg` → `004636-1_frente.jpg`) com prioridade para chaves maiores.
   - Edição manual (`customName`) e filtro `optOnlyMatched`.
   - Sugestão automática de inversão de colunas quando apenas a coluna da direita casa.
3. **Cálculo de Dimensões e MIME (`image-processor.js`)**:
   - Todos os 5 modos: `fit`, `pad` (com e sem `padMargin`), `cover`, `stretch`, `percent`.
   - Apenas largura ou apenas altura informada (cálculo proporcional automático).
   - Comportamento de `noUpscale` para imagens menores que o alvo.
   - `resolveMimeType` para `original`, JPEG, PNG e WebP.
   - Fast-path sem recompressão quando `enabled = false` e `format = 'original'` (bytes idênticos entrada/saída).
4. **Gerador ZIP e CSV (`zip-builder.js`, `csv-exporter.js`)**:
   - Validação de CRC-32 e estrutura ZIP (LFH/CDH/EOCD) abrindo o arquivo gerado via `System.IO.Compression.ZipFile` (Windows/.NET).
   - Preservação de nomes UTF-8 com acentos (`ação.png`).
   - Deduplicação de nomes repetidos (`004636-1.jpg`, `004636-1_2.jpg`).
   - CSV com BOM `\uFEFF`, separador `;` e escape correto de aspas.

### B. Testes de Integração e Fluxo End-to-End (Browser)
1. **Fluxo completo do Editor Original**: arrastar/selecionar imagens, colar lista de 20 itens do Excel, alternar presets (`500×500`, `1000×1000`, `50%`), abrir prévia modal, editar um nome inline, filtrar (`Todas` / `Renomeadas` / `Sem regra`), buscar por nome, baixar imagem individual, baixar ZIP e baixar CSV.
2. **Teste Offline Real**: desabilitar rede no navegador, recarregar a página e executar todo o fluxo do editor + catálogo local sem erros e sem login.
3. **Testes de Segurança (Etapas 4–6)**:
   - Conta A cria produto/imagem no espaço pessoal → Conta B tenta ler/alterar/excluir via API direta Supabase e gerar Signed URL do arquivo → deve receber negação (0 registros / 403).
   - Conta B como `viewer` em uma equipe consegue pesquisar e baixar, mas é bloqueada no backend ao tentar editar/excluir.
   - Verificação automatizada garantindo ausência de `service_role` em qualquer arquivo do repositório.

---

## Próximo Passo

Se estiver de acordo com esta auditoria e arquitetura, autorize o início para que eu:
1. Crie a branch `feature/supabase-product-catalog` a partir de `main`.
2. Execute a **Etapa 1** (extração segura do núcleo sem alterar algoritmos + suíte completa de testes de regressão) e apresente o resultado para revisão antes de avançar para a Etapa 2.
