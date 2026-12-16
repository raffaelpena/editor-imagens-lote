# Etapa 7 — Auditoria final

## Resultado

A suíte de regressão, o E2E Chromium, os testes de políticas em PostgreSQL
incorporado e a auditoria de navegadores passaram no
[CI 49864465142](https://github.com/raffaelpena/editor-imagens-lote/actions/runs/49864465142).
Os testes unitários locais passaram 56/56.

## Lote de 120 imagens

O teste gerou PNGs sintéticos de 160×120, importou pelo formulário,
redimensionou para 128×128 e exportou um ZIP. Conferiu quantidade, CRC-32
e dimensões PNG de cada entrada. Os tempos observados no runner estão em
milissegundos e incluem a automação do navegador.

| Motor | Importação | Exportação | ZIP em bytes |
| --- | ---: | ---: | ---: |
| Chromium | 230 | 2797 | 118002 |
| Firefox | 345 | 905 | 79362 |
| WebKit | 1489 | 1505 | 63882 |

São medições de uma execução com imagens sintéticas pequenas. O teste não mede
pico de memória nem representa o custo de lotes de fotografias grandes.

## Offline e segurança

Chromium e Firefox recarregaram com a rede emulada como offline. Nos três
motores, o servidor retornou 503 durante a recarga e o editor importou outra
imagem pelo cache do Service Worker. WebKit passou nesse cenário. A execução
usa o motor WebKit do Playwright. Safari em macOS e instalação pelo menu do
sistema continuam sem validação direta.

Os testes de integração anteriores no PAPADOG cobriram duas contas temporárias,
isolamento de dados e arquivos, conflitos de versão, recuperação de fotos,
convites, alteração de papéis e revogação de acesso. A limpeza dos dados
temporários foi confirmada. O CI usa PostgreSQL incorporado para testar as
migrações e políticas, sem credenciais de produção.

## Publicação

A branch de trabalho é `feature/supabase-product-catalog`. A `main` permaneceu
em `80be796b09f05a861641169e30547820500a32f2` durante a auditoria.
O merge e a publicação no GitHub Pages dependem da aprovação do relatório
final. Após o merge, verificar o deployment e o acesso HTTPS ao editor.
