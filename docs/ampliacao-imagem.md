# Ampliação de imagens no editor

Referências: página pública [iLoveIMG — Ampliar imagem](https://www.iloveimg.com/pt/ampliar-imagem) e o texto fornecido pelo usuário sobre avaliação de resolução, nitidez e contraste.

O editor oferece atalhos 2× e 4× para o lote. A nova opção **Ajustar nitidez e contraste conforme a foto** mede a variação de bordas e o contraste da imagem renderizada e aplica correções conservadoras. Usa o Canvas do navegador com suavização de alta qualidade e limita saídas ampliadas a 16 megapixels para evitar esgotar a memória. As opções são salvas no projeto.

Esta ampliação é interpolação convencional. Não usa a IA do iLoveIMG, não envia fotos para esse serviço e não reconstrói texto ou detalhes perdidos. Não foram incorporados OpenCV, CLAHE, Lanczos4 nem os valores de corte do exemplo em Python, pois eles exigiriam outra implementação e calibração específica para fotos de produtos. Confira o rótulo e a variante no resultado ampliado.
