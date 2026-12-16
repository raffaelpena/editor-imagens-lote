# Etapa 4 — Autenticação opcional e isolamento

## Configuração

1. Use um projeto Supabase dedicado de homologação. Confira se não há tabelas com os mesmos nomes nem bucket `product-media`. A migração cria perfis e espaços pessoais também para usuários existentes. Revise a migração antes de aplicá-la pelo SQL Editor ou fluxo de migrations.
2. Aplique uma vez [202612160001_editor.sql](../supabase/migrations/202612160001_editor.sql). O esquema `editor_private` deve ficar fora dos esquemas expostos pela API. Mantenha RLS ativo em Storage.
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
