# Etapa 3 — Catálogo local

Abra **Catálogo GTIN / SIG** e cadastre um produto com nome e pelo menos um código principal.
Os códigos são texto. O dígito verificador é validado localmente e não comprova titularidade.
Códigos internos fora do padrão precisam de confirmação no formulário. Cada registro
tem um fornecedor. Para vários fornecedores com o mesmo GTIN, confirme os cadastros
separados e escolha o produto no editor.

## Importação

Exporte uma planilha em UTF-8 como CSV (ponto e vírgula ou vírgula) ou TSV.
Formate os códigos como texto antes da exportação. O editor não consegue recuperar
zeros já eliminados pela planilha. Exemplo fictício:

```csv
nome;fornecedor;gtin;sig;gtins;sigs
Produto A;Loja A;4006381333931;004636-1;96385074;AZ-1|AZ-2
Produto B;Loja B;036000291452;004636-1;;
```

A importação cria produtos em uma transação única. Corrija duplicidades ou GTINs
inválidos antes de reimportar. Exceções são tratadas pelo cadastro individual.
A mesclagem individual acrescenta códigos ao cadastro escolhido, mantém os dados
desse cadastro e não apaga o outro produto.

## Editor e fotos

Escolha **Catálogo GTIN / SIG** em **Renomear usando**. A correspondência é exata
sobre o nome sem extensão, sem diferenciar maiúsculas. Um arquivo como
`004636-1 .png` no exemplo acima precisa de escolha manual. Itens não resolvidos
ficam fora do ZIP e CSV e não podem ser baixados individualmente. Sem correspondência,
o nome é mantido e é possível cadastrar o produto. Modelos aceitam `{gtin}`,
`{sig}`, `{fornecedor}` e `{seq}` (posição no lote). O modo catálogo é temporário.
O modo clássico volta ao recarregar. O projeto mantém as regras clássicas.

Em **Editar e fotos**, adicione originais, baixe ou envie uma versão ao editor.
O botão de salvar versões processadas grava somente os itens vinculados válidos,
um por vez. Uma falha de espaço pode interromper o lote após algumas gravações.
Excluir o produto também exclui suas fotos. O banco local separado
`EditorImagensCatalog` contém os registros e arquivos no perfil do navegador.
Limpar os dados do site pode apagá-los. Não há cópia remota nem sincronização.
