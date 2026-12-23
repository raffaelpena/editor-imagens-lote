# Remoção de fundo no editor

Referência de fluxo: página pública [iLoveIMG — Remover fundo](https://www.iloveimg.com/pt/remover-fundo), observada em 23/12/2025. A página oferece seleção de imagens, processamento, comparação visual e download. O serviço interno e seus modelos não foram copiados.

O editor usa `@imgly/background-removal` 1.7.0 sob licença AGPL-3.0, carregado sob demanda do jsDelivr. O modelo e os arquivos WebAssembly são baixados na primeira execução e a inferência ocorre no navegador. A remoção depende de conexão para o primeiro uso e pode demorar conforme o aparelho. A foto não é enviada ao iLoveIMG.

Na prévia, **Remover fundo com IA** produz um recorte e compõe branco puro por trás. **Restaurar original** desfaz a substituição. No lote, **Remover fundos com IA** processa todas as imagens carregadas, uma por vez, e mantém cada original para restauração individual. Uma falha mantém a imagem anterior. As imagens processadas recebem a marca **Conferir recorte IA**: revise bordas, rótulo e variante antes de exportar. A remoção de fundo não verifica se a foto representa o SKU correto.
