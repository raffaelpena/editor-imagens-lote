# Ampliação de imagens no editor

Referências: página pública [iLoveIMG — Ampliar imagem](https://www.iloveimg.com/pt/ampliar-imagem) e o texto fornecido pelo usuário sobre avaliação de resolução, nitidez e contraste.

O editor oferece atalhos 2× e 4× para o lote. A nova opção **Ajustar nitidez e contraste conforme a foto** mede a variação de bordas e o contraste da imagem renderizada e aplica correções conservadoras. Usa o Canvas do navegador com suavização de alta qualidade e limita saídas ampliadas a 16 megapixels para evitar esgotar a memória. As opções são salvas no projeto.

Esta ampliação é interpolação convencional. Não usa a IA do iLoveIMG, não envia fotos para esse serviço e não reconstrói texto ou detalhes perdidos. Não foram incorporados OpenCV, CLAHE, Lanczos4 nem os valores de corte do exemplo em Python, pois eles exigiriam outra implementação e calibração específica para fotos de produtos. Confira o rótulo e a variante no resultado ampliado.

Os atalhos 2× e 4× ligam o ajuste adaptativo automaticamente. Na prévia, **Comparar original** mostra a entrada ao lado da saída sem afetar o arquivo exportado. Fotos com lado menor que 300 px recebem um aviso para conferir o rótulo ou buscar outra foto. O editor não aplica ampliação neural no lote: ela exigiria um modelo pesado e poderia alterar texto da embalagem.

O editor sinaliza fotos pequenas, imagens que exigem ampliação acima de 1,5× e fotos de resolução não verificada, tanto ao importar quanto ao buscar ou escolher fotos na Ficha E-commerce. O aviso não bloqueia o trabalho. A integração Gemini existente gera textos a partir de dados de produto; não recebe pixels para restaurar imagens. Por desempenho e fidelidade do rótulo, a checagem de qualidade permanece local e imediata.

Na prévia há um menu **Gemini (opcional)**. **Avaliar foto** envia uma cópia reduzida ao Gemini para uma segunda opinião sobre nitidez, cortes, fundo e legibilidade. **Melhorar foto** pede uma nova imagem ao modelo de imagens; ela aparece como candidata e só entra no lote após **Usar esta versão**. A foto anterior pode ser restaurada. O modelo pode modificar texto e detalhes da embalagem, então confira marca, peso, sabor, variante e rótulo antes de usar. Essas ações exigem login, conexão e a chave Gemini configurada no Supabase; não são executadas automaticamente no lote.
