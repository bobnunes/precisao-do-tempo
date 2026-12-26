# Precisão do Tempo — Requisitos (v1)

Data: 15/12/2026 · Status: aguardando aprovação

## Objetivo
App Android de previsão do tempo com dados oficiais do INMET e avisos meteorológicos.

## Fonte de dados
Somente o INMET, que é gratuito e não exige cadastro.

| Endpoint | Uso | Situação em 15/12/2026 |
|---|---|---|
| `apiprevmet3.inmet.gov.br/previsao/{código IBGE}` | Previsão por município (manhã/tarde/noite, ~5 dias) | Respondeu pelo navegador |
| `apiprevmet3.inmet.gov.br/avisos/ativos` | Avisos de hoje e dos próximos dias, com polígono e severidade | Respondeu pelo navegador |

Risco: o servidor reiniciou a conexão quando foi acessado por `curl` e só respondeu pelo navegador. O primeiro protótipo precisa confirmar que o Android acessa a API (testar o User-Agent).

## Funcionalidades escolhidas

### Previsão
- **P1:** previsão por município com resumo, máxima e mínima, vento, umidade e ícone

### Alertas
- **A1:** lista de avisos ativos para a cidade, com severidade, início e fim
- **A2:** avisos publicados para os próximos dias
- **A3:** notificação push de aviso novo, com o app fechado (verificação periódica em segundo plano)
- **A4:** mapa com as áreas dos avisos, coloridas pela severidade

### Recursos gerais
- **R1:** localização por GPS, convertida para o município IBGE
- **R2:** cidades favoritas
- **R3:** widget na tela inicial
- **R4:** funcionamento sem internet, mostrando o último dado salvo

## Distribuição
APK instalado direto no celular, sem Play Store.

## Fora do escopo (v1)
Climatempo, previsão horária e de 15 dias, dados de estações automáticas e publicação na Play Store.

## Proposta técnica (a aprovar)
- Kotlin + Jetpack Compose (Android nativo)
- WorkManager para checar avisos em segundo plano. O mínimo do Android é a cada 15 min; a proposta é 30 min.
- Jetpack Glance para o widget
- Mapa com osmdroid (OpenStreetMap), que dispensa chave do Google
- Room para o cache offline e as favoritas
- Ponto em polígono, para saber se um aviso atinge a cidade, calculado no próprio app

## Fases
0. Protótipo: confirmar o acesso à API do INMET a partir do Android
1. Previsão + GPS + favoritas
2. Avisos (lista + próximos dias) + mapa
3. Notificações em segundo plano
4. Widget + modo offline
5. APK final

## Alteração em 15/12/2026: arquitetura híbrida
A pedido do usuário (testar aqui no Claude e atualizar o app sem reinstalar), a proposta técnica mudou: as telas viraram um site em `web/`, publicado no GitHub Pages, e o APK virou uma casca WebView. Detalhes em `docs/03_arquitetura_hibrida.md`. Compose, Room e osmdroid saíram. Mapa: Leaflet. Cache offline: service worker + localStorage.

Estado das telas web (v0.1.0): P1, A1, A2, R1 (GPS ainda não testado num aparelho), R2 e R4 parcial (último dado salvo no localStorage; falta o service worker) estão prontos. A3, A4 e R3 ainda faltam.

## Alteração em 16/12/2026: chuva por horário (v0.2.0)

- Novo card "Chuva por horário" entre a previsão de hoje e a dos próximos dias: gráfico de área com mm de chuva em cada hora do dia, toque para ver hora a hora (mm e chance), tabela "Ver hora a hora" e linha "agora".
- **Exceção à regra "só INMET":** o INMET não publica chuva em mm por hora para cada município (a previsão dele tem só manhã/tarde/noite em texto). Por decisão do usuário, só este card usa o Open-Meteo (gratuito, sem chave, modelos numéricos). Avisos e previsão continuam 100% INMET. O card e o rodapé citam a fonte.
- Coordenadas do município: geocodificação do Open-Meteo por nome + estado, preferindo a sede do município; guardadas em `pdt:coord:<IBGE>`. Pelo GPS, guarda a posição real.

## Alteração em 16/12/2026: radar de chuva (v0.7.1)

Pedido: tela de radar parecida com a do RainViewer, mostrando onde a chuva está e para onde vai.
O INMET não publica radar aberto, e a versão gratuita do RainViewer deixou de ter previsão.
Opção aprovada pelo usuário: **radar do RainViewer nas últimas 2 horas + previsão do Open-Meteo nas próximas 8 horas**.

- Radar: RainViewer (gratuito, sem chave), quadros de 10 em 10 minutos, zoom máximo 7, esquema de cores "Universal Blue".
  A cobertura depende dos radares existentes: boa no Sul, Sudeste e parte do Nordeste, com falhas no Norte e Centro-Oeste.
- Previsão: Open-Meteo em grade de 21 × 15 pontos em volta do centro do mapa, de hora em hora, desenhada com a mesma escala de cores do radar.
  É modelo numérico, menos detalhado que o radar; refeita ao arrastar o mapa para longe e guardada por 30 minutos.
- Mapa de fundo: Esri "Dark Gray Canvas" (gratuito, sem chave). O CARTO foi descartado porque passou a exigir chave.
- Biblioteca de mapa: Leaflet 1.9.4 dentro do app (web/vendor/leaflet), conferido com o pacote oficial do npm.

## Alteração em 16/12/2026: previsão de 15 dias (v0.8.0)

Pedido: card com a previsão dos próximos 15 dias, logo depois de "Ao longo do dia".
O INMET publica só 5 dias. Decisões do usuário:
- **O card inteiro vem do Open-Meteo** (tipo de tempo pelo código da OMM, máxima, mínima, chuva em mm e chance de chuva), para ficar uniforme do 1º ao 15º dia.
- **O card "Próximos dias" (5 dias do INMET em barras) foi removido** da tela. O widget continua usando os dias do INMET.

## Alteração em 16/12/2026: tela do dia (v0.9.0)

Tocar na área de "agora" (data, ícone, temperatura, descrição, máx/mín) abre a tela **Hoje** (`#dia`), com:
Ao longo do dia, Chuva por horário, Temperatura hoje, Chance de chuva e umidade, e Detalhes de hoje.
A tela principal fica com: agora, Próximos 15 dias, Radar de chuva e Avisos. Voltar pela seta ou pelo botão do celular.

## Alteração em 16/12/2026: nove recursos novos (site v0.10.0, APK 1.3.0)

O usuário pediu todas as sugestões. Fontes aprovadas junto (exceções ao "só INMET"):
- **Open-Meteo:** chuva de 15 em 15 minutos (aviso "chuva chegando"), vento, rajadas, sensação térmica e índice UV por hora, e qualidade do ar (índice europeu, modelo CAMS).
- **Fase da lua:** calculada no próprio app. Nascer e pôr do sol continuam vindo do INMET.

Recursos:
1. **Notificação de alerta do INMET** (APK): nova verificação a cada 30 min, com o app fechado; avisa só os alertas ainda não vistos.
2. **Chuva chegando**: aviso na tela principal (próximas 3 h, toque abre o radar) e notificação (APK) quando a chuva deve começar na próxima hora, no máximo uma a cada 3 h.
3. **Funcionar sem internet**: service worker (`web/sw.js`) guarda a página, os scripts, a lista de municípios e os fundos. O `VERSAO` do sw.js muda junto com o do app.js.
4. **Vento e sensação térmica** (tela Hoje), a cada 3 horas.
5. **Índice UV e qualidade do ar** (tela Hoje).
6. **Sol e lua** (tela Hoje): arco do sol e fase da lua como se vê no hemisfério sul.
7. **Resumo da manhã** (APK): notificação diária no horário escolhido, com a previsão do INMET.
8. **Suas cidades** (tela principal): as favoritas com o agora e a máxima/mínima.
9. **Compartilhar** a previsão como imagem (no APK abre o menu de compartilhar do Android).

As notificações são configuradas pelo sino no topo (só aparece no APK 1.3.0) e seguem a cidade aberta no app.

## v0.11.0 — Pressão atmosférica (tela "Hoje")

- Card novo depois de "Vento e sensação térmica": pressão de agora (hPa, ao nível do mar), tendência e o que ela significa para o tempo.
- Fonte: Open-Meteo (`pressure_msl` por hora). Aprovado pelo usuário: a previsão do INMET não traz pressão e os dados das estações exigem chave de acesso.
- A tendência compara com **12 horas atrás**, não 3 h: no Brasil a pressão oscila 2 a 3 hPa todo dia (maré atmosférica), o que faria um "subindo/caindo" falso.
  - Estável: variação menor que 2 hPa; Subindo/Caindo: 2 a 5 hPa; rápido: mais de 5 hPa.
  - Nível: alta ≥ 1020 hPa, baixa ≤ 1008 hPa.
- Mostra um gráfico pequeno de 12 h antes (linha cheia) a 12 h depois (tracejada), a frase do significado, a tendência das próximas 12 h e um "Como ler a pressão" que abre ao tocar.
- Dado guardado no aparelho por até 3 h.

## v0.12.0 + APK 1.4.0 — oito funcionalidades novas (pedido de 17/12/2026)

Fontes: Open-Meteo (previsão por hora e reanálise ERA5 do arquivo histórico), já aprovado pelo usuário; raios do satélite GOES-19 (NOAA, dados públicos), aprovado pelo usuário em 17/12/2026.

1. **Conforto térmico** (tela "Hoje"): ponto de orvalho agora com nível (seco < 10°, confortável < 15°, começa a abafar < 18°, abafado < 21°, muito abafado < 24°, opressivo), umidade, horário mais abafado e umidade mínima do dia.
2. **Umidade baixa**: aviso na tela principal quando a mínima de hoje ou de amanhã for ≤ 30% (Atenção 21–30%, Alerta 12–20%, Emergência < 12%) e notificação no APK 1.4.0 (uma por dia, entre 7h e 21h).
3. **Comparação com ontem** (tela principal): máxima e mínima de hoje contra as de ontem, arredondadas.
4. **Visibilidade e nuvens baixas** (tela "Hoje"): visibilidade agora e a cada 3 h, aviso de neblina nas próximas 12 h e altura da base das nuvens (≈ 125 m por grau entre temperatura e orvalho, só com nuvem baixa ≥ 25%).
5. **Mudança brusca**: aviso na tela principal e notificação no APK quando a máxima ou a mínima mudarem 8° ou mais de hoje para amanhã ou depois de amanhã, ou a pressão cair mais de 5 hPa em 12 h.
11. **Radar com camadas**: Chuva, Temperatura e Vento (Open-Meteo agora, grade de 11 x 9 pontos para respeitar o limite de 600 consultas por minuto).
12. **Raios** (satélite GOES-19, últimos 10 min, atualiza a cada 2 min, cerca de 8 MB na primeira vez): leitura dos arquivos NetCDF4 com a biblioteca jsfive (domínio público) em `web/vendor/jsfive/`. Leitura testada em 17/12/2026 (169 raios num arquivo de 20 s, `flash_lat`/`flash_lon` em float32 sem escala); botão liberado na v0.12.1.
15. **Personalizar a tela "Hoje"**: botão no fim da tela; ordem e cards visíveis guardados no aparelho.
16. **Histórico do mês** (tela principal): chuva, dias com chuva e médias de máxima e mínima do dia 1 até ontem, comparados com o mesmo período dos 10 anos anteriores (reanálise ERA5), gráfico de barras por ano e média do mês inteiro.

## v0.14.x e APK 1.5.0: previsão pelo Open-Meteo (26/12/2026, aprovado pelo usuário)
- Toda a previsão (telas, widget e resumo da manhã) vem do Open-Meteo. O número grande é a temperatura de agora, não mais a máxima do período.
- Do INMET ficam só os avisos oficiais. Eles carregam à parte: se o INMET demorar ou falhar, a previsão aparece normalmente e o cartão diz que não conseguiu consultar.
- Widget (APK 1.5.0): as telas mandam só a cidade e as coordenadas (`atualizarWidgetCidade`); ele baixa a previsão sozinho. Nos APKs até 1.4.0 o widget continua com a previsão do INMET.
- As regras de período, descrição, ícone e cenário existem em dois lugares e precisam andar juntas: `web/app.js` e `WidgetDados.kt`.
- Municípios que o geocodificador do Open-Meteo não acha são buscados no OpenStreetMap (Nominatim).
