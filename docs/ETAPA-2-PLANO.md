# Plano Técnico — Etapa 2: Evolução Funcional, Visual, Persistência Local e PWA

**Branch:** `feature/supabase-product-catalog` (baseada na `main` em `80be796`, ponto de partida da Etapa 2 em `5551846`).

---

## 1. Funcionalidades Existentes (Preservação Obrigatória)

Confirmadas por inspeção direta do código atual (`src/core/*`, `src/app.js`, `index.html`) e pelos 18 testes de regressão + 7 testes E2E:

- **Renomeação em lote (`src/core/rules.js`)**: modos *Lado a Lado* e *Colar do Excel*, auto-detecção de colagem de 2 colunas, limpeza de espaços e caracteres invisíveis (`\u200B-\u200D\uFEFF`, `\u00A0`), matching exato (inclusive sem extensão na lista com `optIgnoreExt` desmarcado e com espaço antes da extensão), matching parcial com prioridade por maior chave, proteção de códigos com ponto (`004.636-1`), inversão de colunas com sugestão automática, edição manual inline e filtro `optOnlyMatched`.
- **Processamento de imagens (`src/core/image-processor.js`)**: redimensionamento via Canvas com `imageSmoothingQuality = 'high'`, presets rápidos (`500×500`, `800×800`, `1000×1000`, `1200×1200`, `1920×1080`, `50%`), modos `fit`, `pad` (cor de fundo, transparência PNG/WebP e margem interna `%`), `cover`, `stretch` e `percent`, opção `noUpscale`, conversão `original` / JPG / PNG / WebP com qualidade configurável e fast-path lossless byte-a-byte.
- **Exportação (`src/core/zip-builder.js`, `src/core/csv-exporter.js`)**: gerador ZIP STORE em JS puro com CRC-32 e flag UTF-8 (`0x0800`), deduplicação de nomes (`_2`, `_3`), download individual, barra de progresso e relatório CSV com BOM `\uFEFF` e separador `;`.
- **Operação local**: processamento 100% no navegador, sem login e sem envio para servidores.

---

## 2. Funcionalidades Novas da Etapa 2

### Subetapa 2.1 — Estrutura Funcional e Visual Desktop + Gestão de Projetos
- **Shell de aplicação desktop**: navegação lateral fixa (recolhível no mobile), barra superior do workspace ativo, área principal focada nas imagens e painel dedicado de ferramentas.
- **Visualização flexível de imagens**: alternância entre **Lista** (detalhada) e **Grade** (miniaturas maiores com edição inline de nome e ações rápidas).
- **Gestão real de projetos (camada desacoplada de repositório em `src/core/projects.js`)**:
  - criar novos projetos (em branco ou a partir da configuração atual);
  - salvar alterações do projeto ativo (com indicador visual de alterações pendentes);
  - listar projetos recentes na barra lateral e na visão dedicada **Projetos** (com busca);
  - abrir projetos restaurando regras, modo de entrada, opções de matching, configuração de redimensionamento/formato e modo de visualização;
  - renomear projetos via modal dedicado;
  - duplicar projetos;
  - excluir projetos com modal de confirmação explícita.
- **Estados vazios e feedback claros**: estados vazios para lista de imagens, projetos recentes e listagem de projetos; toasts de confirmação; indicadores de estado do projeto e processamento.

### Subetapa 2.2 — Persistência Local em IndexedDB
- Substituição transparente do repositório em memória por `IndexedDbProjectRepository` (`src/storage/idb.js`), mantendo exatamente a mesma interface assíncrona.
- Banco `EditorImagensDB` com controle de versão e migrações (`onupgradeneeded`), recuperação automática após `F5` (projeto ativo, configurações e projetos salvos), tratamento de erros de cota/acesso (`QuotaExceededError`, indisponibilidade em aba anônima restrita) e monitoramento de espaço (`navigator.storage.estimate()`).
- **Estratégia consciente de armazenamento de imagens**:
  - Metadados do projeto, regras `De → Para` e configurações de redimensionamento/formato são leves (alguns KB) e sempre persistidos.
  - **Resultados processados NÃO são armazenados por padrão** (são determinísticos e reprocessáveis localmente via Canvas sob demanda, evitando multiplicar o consumo de espaço).
  - **Imagens originais** só são persistidas localmente de forma opcional/controlada por projeto, com limite configurável de tamanho, deduplicação por hash e limpeza explícita quando o projeto é excluído.

### Subetapa 2.3 — PWA e Funcionamento Offline Confiável
- Manifesto Web (`manifest.webmanifest`) e ícones para instalação como aplicativo desktop/mobile.
- Service Worker (`sw.js`) com estratégia cache-first para o shell estático (HTML, CSS e módulos ES em `src/`), versionamento de cache, limpeza automática de caches antigos e fluxo seguro de atualização (sem quebrar sessões ativas no GitHub Pages).

---

## 3. Proposta de Organização Visual

```text
+-----------------------------------+---------------------------------------------------------------+
| SIDEBAR LATERAL (256px)           | BARRA DO WORKSPACE                                            |
| • Marca & Modo Local              | Projeto ativo [nome] [Salvar] [+ Novo]  |  Resumo + Status    |
| • Navegação:                      +---------------------------------------+-----------------------+
|   - Editor em Lote (principal)    | ÁREA PRINCIPAL DE TRABALHO            | PAINEL DE FERRAMENTAS |
|   - Projetos (contador)           | • Dropzone de importação              | • Lista De → Para     |
| • Projetos Recentes               | • Toolbar: Filtros, Busca,            |   (Lado a Lado /      |
|   - Atalhos rápidos + [+ Novo]    |   Toggle [Lista | Grade]              |    Colar do Excel)    |
| • Rodapé de status local          | • Banner de sugestão de inversão      | • Resolução & Formato |
|                                   | • Lista ou Grade de Imagens           |   (Presets, modos,    |
|                                   | • Rodapé de Exportação:               |    qualidade)         |
|                                   |   Progresso + Resumo + [CSV] [ZIP]    |                       |
+-----------------------------------+---------------------------------------+-----------------------+
```

- **Princípio visual:** limpo, legível e produtivo (sem excesso de animações ou ornamentos). A lapidação estética detalhada fica para etapa posterior.
- **Compatibilidade responsiva:** em telas menores (`<= 1180px`), o painel de ferramentas empilha abaixo/acima da área principal e a sidebar recolhe sob botão de menu.

---

## 4. Arquitetura de Persistência (Contrato Único e IndexedDB)

- **Contrato único (`ProjectRepository`, implementado igualmente por `MemoryProjectRepository` e `IndexedDbProjectRepository`):**
  - Projetos: `list()`, `get(id)`, `create({ name, snapshot })`, `update(id, snapshot)`, `rename(id, newName)`, `duplicate(id, customName?)`, `remove(id)`, `clear()`
  - Estado da aplicação: `getAppState()`, `saveAppState(patch)`, `clearAppState()`
  - Ciclo de vida e metadados: `isPersistent`, `close()`
- **Escopo explícito de imagens na Subetapa 2.2:**
  - Projetos persistem **regras `De → Para`, modo de entrada, opções de matching, configuração de redimensionamento/formato e modo de visualização (`Lista`/`Grade`)**.
  - **Imagens carregadas permanecem apenas na sessão atual** (sem upload, sem gravação automática de originais e sem salvar resultados processados). Nenhum contador enganoso de imagens é gravado como se fossem arquivos persistidos.
- **Subetapa 2.2 (`src/storage/idb.js` — `EditorImagensDB`, versão 2):**
  - Stores:
    - `projects` (`keyPath: 'id'`, índices `updatedAt` e `name`)
    - `app_state` (`keyPath: 'key'`, registro `'workspace'` com `activeProjectId`, `draftSnapshot`, `isDirty`, `updatedAt`)
  - Migrações versionadas (`0 → 1`: criação das stores; `1 → 2`: índice `name` e saneamento de registros legados da v1 removendo `imageCountSnapshot` e aplicando `schemaVersion = 2`).
- **Proteção contra corrupção, falhas e cota:** validação estrita antes da transação (`StorageError` tipado: `UNAVAILABLE`, `QUOTA_EXCEEDED`, `INVALID_DATA`, `NOT_FOUND`, `TRANSACTION_FAILED`), cópias defensivas em todas as leituras/escritas, tratamento de `versionchange` e fallback seguro para `MemoryProjectRepository` se IndexedDB estiver indisponível.

---

## 5. Arquivos Criados ou Alterados por Subetapa

- **Ajuste isolado de CI (antes da 2.1):**
  - Alterado: `tests/e2e-browser.test.mjs` (flags headless estáveis contra travamento de D-Bus/keyring e timeout realista de inicialização do Chrome no runner frio `ubuntu-latest`, mantendo 100% das asserções).
- **Subetapa 2.1 (executada agora):**
  - Criado: `docs/ETAPA-2-PLANO.md`
  - Criado: `src/core/projects.js` (modelo de projeto, validação, sanitização de snapshot, `MemoryProjectRepository`)
  - Criado: `tests/projects.test.mjs` (testes unitários de CRUD, ordenação, renomeação, duplicação, isolamento de snapshot e exclusão)
  - Alterado: `index.html` (layout desktop com sidebar, navegação, barra de workspace, visão Projetos, toggle Lista/Grade, modais de projeto e confirmação de exclusão — preservando todos os IDs do editor original)
  - Alterado: `src/styles.css` (estilos do layout desktop, sidebar, grade de imagens, visão de projetos e modais)
  - Alterado: `src/app.js` (integração da navegação, gestão de projetos, toggle Lista/Grade e modais — sem alterar algoritmos em `src/core/rules.js`, `image-processor.js`, `zip-builder.js`, `csv-exporter.js`)
  - Alterado: `tests/e2e-browser.test.mjs` (novos cenários E2E para projetos, renomeação/exclusão com confirmação, troca Lista/Grade e preservação total do fluxo de imagem/ZIP/CSV)
  - Alterado: `.github/workflows/ci.yml` (executar também `tests/projects.test.mjs`)
- **Subetapa 2.2:**
  - `src/storage/idb.js`, integração em `src/app.js`, testes de persistência após `F5` e migração de versão.
- **Subetapa 2.3:**
  - `manifest.webmanifest`, `sw.js`, ícones PWA, registro seguro no `src/app.js` e testes E2E offline.

---

## 6. Riscos e Estratégia de Testes

### Diagnóstico do Timeout no CI (Run `48857660749`)
- A análise direta dos logs do run `48857660749` confirmou que os 18 testes de regressão passaram e que o erro ocorreu exclusivamente no hook `before` de `tests/e2e-browser.test.mjs`:
  - `Chrome startup timeout` após `12000ms`, com erros repetidos de `dbus/bus.cc:405 Failed to connect to the bus` no runner frio `ubuntu-latest` (~9s apenas para iniciar os subsistemas de D-Bus/keyring antes de emitir `DevTools listening on ws://...`).
- **Correção real (sem mascarar falhas):** adicionar flags padronizadas de Chrome headless em CI (`--no-first-run`, `--no-default-browser-check`, `--disable-extensions`, `--disable-background-networking`, `--disable-component-update`, `--disable-sync`, `--password-store=basic`, `--use-mock-keychain`), elevar o timeout de boot para `30000ms` e consultar `DevToolsActivePort` como fallback de leitura do endpoint WebSocket.

### Demais Riscos e Mitigações
1. **Regressão nos seletores/fluxo do editor original:** mitigado preservando integralmente todos os IDs DOM existentes e executando `tests/regression.test.mjs` + `tests/e2e-browser.test.mjs` antes e depois de cada subetapa.
2. **Mutação acidental entre projeto aberto e projetos salvos:** mitigado por clonagem defensiva de snapshots em `src/core/projects.js` + teste unitário específico.
3. **Exclusão acidental de projeto:** mitigado por modal de confirmação explícita (sem `window.confirm` nativo).
4. **Poluição visual:** mitigado mantendo o Editor em Lote como visão inicial padrão, com 2 ações principais visíveis (`Relatório CSV` e `Processar e Baixar ZIP`) e sem telas intermediárias obrigatórias.

---

## 7. Divisão em Subetapas Pequenas

| Subetapa | Foco | Escopo Excluído | Status |
| :--- | :--- | :--- | :---: |
| **Ajuste CI** | Estabilizar inicialização do Chrome headless no E2E (causa raiz do run `48857660749`) | Não altera app nem mascara asserções | Executado antes da 2.1 |
| **Subetapa 2.1** | Layout desktop (sidebar, projetos recentes, painel de ferramentas, Lista/Grade) + gestão real de projetos em memória (`ProjectRepository`) + testes unitários e E2E | Sem IndexedDB, sem PWA/SW, sem Supabase, sem GTIN/SIG | **Em execução agora** |
| **Subetapa 2.2** | Persistência local real em IndexedDB (`EditorImagensDB`), migrações, recuperação após `F5`, estratégia de espaço para imagens e testes de reload | Sem PWA/SW, sem Supabase, sem GTIN/SIG | Implementada |
| **Subetapa 2.3** | PWA instalável (`manifest.webmanifest`, ícones), Service Worker offline seguro para GitHub Pages e teste E2E offline | Sem Supabase, sem GTIN/SIG | Implementada |

### Operação offline e atualização

Abra o editor com rede via HTTPS ou localhost e aguarde “Editor disponível offline”.
Use o mesmo perfil do navegador e o mesmo endereço para voltar sem rede.
Limpar os dados do site pode apagar o cache e os projetos. As imagens continuam
apenas na sessão. Exporte o lote antes de fechar.

Ao publicar mudanças, atualize a lista de arquivos em `sw.js` e incremente a
versão do cache. A instalação exige todos os arquivos. Uma nova versão aguarda
o fechamento das abas antigas e remove somente caches antigos deste editor e escopo.

A suíte de navegador roda com perfis separados online e offline. Após o primeiro
acesso, o cenário offline bloqueia o servidor e a rede da página, desativa o
cache HTTP e abre a raiz do subdiretório antes de repetir os fluxos do editor.
A instalação via menu do sistema e a reabertura após encerrar o navegador
continuam como verificações manuais.
