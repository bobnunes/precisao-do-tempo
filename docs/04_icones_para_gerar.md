# Ícones de previsão para gerar com outra IA (versão enxuta)

Fonte: catálogo oficial de condições do INMET (`apiprevmet3.inmet.gov.br/condicoes`, 58 descrições, consultado em 16/12/2026), agrupado só pelas condições realmente diferentes: **11 condições, 13 imagens** (2 delas têm versão noite).

---

## Texto para mandar à outra IA (copie daqui até o fim)

Crie um conjunto de 13 ícones de previsão do tempo para um app de celular com visual escuro.

**Estilo (igual em todos):**
- PNG com fundo transparente, quadrado, 512 x 512 px, desenho centralizado com margem de uns 10%.
- Visual 3D suave e moderno, com leve brilho (glow). Nuvens em cinza-azulado translúcido, sol em laranja/dourado, lua em branco-azulado, gotas em azul brilhante, raio em amarelo.
- Deve combinar com fundo quase preto (#05070D) e destaques azul (#4F8DFF) e laranja (#FF9A4D).
- Sem texto, sem moldura, sem sombra de chão. Mesma luz, mesma perspectiva e mesmo tamanho em todos, para formarem um conjunto.

**Imagens (nome do arquivo — o que desenhar):**
1. `ensolarado-dia` — sol brilhante, no máximo uma nuvem pequena
2. `ensolarado-noite` — lua crescente com estrelas, no máximo uma nuvem pequena
3. `parcialmente-nublado-dia` — sol parcialmente atrás de 2 ou 3 nuvens
4. `parcialmente-nublado-noite` — lua parcialmente atrás de 2 ou 3 nuvens
5. `nublado` — nuvens grandes cobrindo todo o céu, sem sol nem lua
6. `chuvoso` — nuvem cinza com gotas finas e moderadas caindo
7. `chuva-forte` — nuvem escura com muitas gotas grossas e inclinadas
8. `tempestade` — nuvem escura com chuva forte e um raio
9. `neblina` — faixas horizontais de névoa branca-azulada (pode ter uma nuvem por trás)
10. `nevoa-seca` — faixas de névoa amarelada/bege com sol alaranjado e fraco ao fundo (fumaça, poeira)
11. `granizo` — nuvem escura com pedrinhas de gelo brancas caindo
12. `geada` — cristais de gelo sobre folha ou grama congelada, tons azul-gelo
13. `neve` — nuvem com flocos de neve caindo

---

## Como cada descrição do INMET vira uma imagem (para o app)

| Imagem | Descrições do INMET que usam essa imagem |
|---|---|
| ensolarado (dia/noite) | Claro; Poucas nuvens |
| parcialmente-nublado (dia/noite) | Muitas nuvens; Nublado a parcialmente nublado; Claro a parcialmente nublado passando a nublado |
| nublado | Nublado; Encoberto |
| chuvoso | Todas com chuvisco, chuva, chuva isolada ou possibilidade de chuva (com poucas nuvens, muitas nuvens, nublado ou encoberto) |
| chuva-forte | Todas com pancadas de chuva sem trovoada |
| tempestade | Todas com pancadas de chuva e trovoadas (isoladas ou não, inclusive "por vezes forte") |
| neblina | Névoa úmida; Nevoeiro; Nevoeiro e/ou névoa úmida |
| nevoa-seca | Névoa seca (claro ou poucas nuvens com névoa seca) |
| granizo | Muitas nuvens, pancadas de chuva e possível queda de granizo |
| geada | Todas com geada (com ou sem "possibilidade") |
| neve | Encoberto com queda de neve; Nublado com possibilidade de queda de neve |

A versão noite é usada só no período da noite; as demais imagens servem para dia e noite.
