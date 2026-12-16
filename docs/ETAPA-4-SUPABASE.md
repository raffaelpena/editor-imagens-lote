# Etapa 4 — Autenticação opcional e isolamento

## Configuração

1. Use um projeto Supabase dedicado de homologação. Confira se não há tabelas com os mesmos nomes nem bucket `product-media`. A migração cria perfis e espaços pessoais também para usuários existentes. Revise a migração antes de aplicá-la pelo SQL Editor ou fluxo de migrations.
2. Aplique uma vez [20261216150222_202612160001_editor.sql](../supabase/migrations/20261216150222_202612160001_editor.sql). O esquema `editor_private` deve ficar fora dos esquemas expostos pela API. Mantenha RLS ativo em Storage.
3. Habilite e-mail e senha e configure a URL do site para a versão que está sendo testada. O cadastro pode exigir confirmação por e-mail. Depois de confirmar, entre manualmente.
4. Configure [config.js](../src/cloud/config.js) com a URL HTTPS do projeto e exclusivamente a chave publishable ou anon. Nunca use secret ou service_role. Incremente a versão do cache em sw.js. Feche as abas da versão anterior para ativar a atualização.

O login usa a API HTTP do Supabase e consulta o espaço pessoal. A sessão fica em memória até expirar, sair ou recarregar. O Service Worker não armazena chamadas de autenticação. Os dados locais são compartilhados por quem usa o mesmo perfil do navegador, inclusive depois de sair. Use perfis separados em computadores compartilhados.

O login não envia produtos, fotos ou projetos. A sincronização e o uso de URLs assinadas ficam para a etapa seguinte. A gestão de equipes continua desativada.

## Testes

Execute `node --test tests/*.test.mjs` com Chromium disponível. A suíte de autenticação usa respostas simuladas. Para ensaiar a migração em um PostgreSQL descartável com tabelas simulando Auth e Storage:

```sh
npm install --prefix supabase/tests --no-save --ignore-scripts --no-audit --no-fund @electric-sql/pglite@0.6.3
node supabase/tests/local.mjs
```

O teste de SQL não se conecta ao Supabase. Valida políticas com duas identidades, papéis, referências entre espaços e restrições do bucket.

## Pendências de homologação

- Confirmar cadastro, login e saída com duas contas de teste em perfis distintos e consultar os espaços pessoais via API.
- Verificar com tokens de usuário que cada conta só acessa o próprio produto e seus arquivos. Validar upload, download por URL assinada, expiração, bloqueio entre contas e remoção pelo proprietário. Excluir arquivos antes dos produtos vinculados.
- Repetir o fluxo offline com a configuração ativa. Verificar também o retorno ao modo local após a sessão expirar.

## Homologação no PAPADOG — 2026-12-16

Projeto PAPADOG, região us-east-1, reativado e confirmado como ACTIVE_HEALTHY.
Antes da aplicação, não havia tabelas públicas, usuários nem buckets.
A migração inicial foi aplicada pela Management API, com HTTP 200.
A consulta posterior confirmou RLS nas nove tabelas e o bucket product-media privado.

Foram executadas 21 verificações reais por HTTP: criação temporária de duas contas,
login por senha, consulta dos espaços pessoais, inserção e leitura pelo proprietário,
negação de leitura e inserção de produtos por outra conta, acesso anônimo negado,
upload, download, criação de URL assinada pelo proprietário, negação de assinatura e
leitura pela outra conta, exclusão de teste e logout. Os usuários temporários foram
excluídos e a consulta final confirmou zero usuários, espaços, produtos e objetos.
A expiração e abertura de URL assinada não foram testadas nesta rodada.
A confirmação de cadastro por e-mail permanece habilitada e precisa ser validada
quando a URL definitiva de implantação for configurada.

O cliente passa a usar exclusivamente a chave publishable do PAPADOG.
Nenhuma credencial administrativa foi incluída no repositório.
O editor ainda não sincroniza produtos, projetos ou fotos automaticamente.

A Management API registrou a versão 20261216150222, com nome 202612160001_editor.
O arquivo versionado usa esse identificador atribuído pelo servidor para evitar
reaplicação da migração em futuros comandos da CLI.
