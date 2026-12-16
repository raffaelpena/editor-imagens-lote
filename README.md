# Editor de Imagens em Lote

Editor web para renomear, redimensionar e converter imagens no navegador.
O processamento local funciona sem conta. Projetos e catálogo local são salvos
no perfil do navegador. As imagens importadas para o editor permanecem na sessão.

## Uso

Abra o [editor publicado](https://raffaelpena.github.io/editor-imagens-lote/).
Importe imagens, configure as regras De → Para ou escolha o catálogo GTIN/SIG,
ajuste resolução e formato e baixe o ZIP ou relatório CSV. O catálogo permite
cadastrar fornecedores, códigos alternativos e fotos.

Após aparecer **Editor disponível offline**, o navegador pode reabrir o editor
sem rede neste endereço. Limpar os dados do site pode apagar projetos, catálogo
e fotos locais. Exporte os resultados antes de fechar o lote.

## Conta e equipe

Em **Conta e equipe**, entre para acessar o espaço pessoal ou uma equipe.
O proprietário cria equipes e gera códigos de convite para e-mails confirmados.
Compartilhe o código com o destinatário. A sincronização exige seleção e envio
explícitos. Fotos enviadas ficam no bucket privado do espaço. A tela permite
revisar conflitos, consultar versões e recuperar uploads sem registro.

## Desenvolvimento

Sirva a pasta por HTTP, por exemplo com `python3 -m http.server`.
Execute os testes com Node.js 22 ou superior.

```sh
node --test tests/*.test.mjs
npm install --prefix tests/browser-tools --no-save --ignore-scripts playwright@1.56.1
node tests/browser-tools/node_modules/playwright/cli.js install chromium firefox webkit
node tests/browser-audit.mjs
```

A suíte E2E principal requer Chrome/Chromium instalado. A auditoria de navegadores
processa 120 imagens e verifica o ZIP e a reabertura offline em Chromium, Firefox
e WebKit. O CI instala as dependências de teste e executa as duas suítes.

As migrações do Supabase ficam em `supabase/migrations`. A configuração pública
do cliente fica em `src/cloud/config.js`. Consulte os relatórios em `docs/`
para os procedimentos de acesso e validação.
