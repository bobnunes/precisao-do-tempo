# Decisão: app híbrido com telas web publicadas no GitHub Pages

Data: 15/12/2026 · Status: decidido pelo usuário

## Contexto
O usuário quer:
1. abrir e testar o app aqui no Claude antes de gerar o APK;
2. instalar o APK uma vez e receber atualizações sem reinstalar.

## Decisão
- **Telas = site estático** (`web/`: HTML, CSS e JS, sem etapa de build), publicado no **GitHub Pages**. É o mesmo site que abre na aba do navegador do Claude e no celular.
- **APK = casca Android** (Kotlin) com uma WebView que carrega o site, mais o que só o Android faz:
  - permissão de GPS repassada para a WebView;
  - verificação de avisos em segundo plano (WorkManager) e notificação (A3);
  - widget na tela inicial (R3);
  - ponte JS↔Android para a casca saber as cidades favoritas.
- **Atualização:** publicar o site atualiza o app na próxima abertura. Um service worker com rede primeiro serve a versão nova e mantém a última em cache para uso offline (R4). A casca só precisa de reinstalação quando mudar código Android (notificação, widget, permissões).

## Consequências
- O INMET e o IBGE liberam CORS (`Access-Control-Allow-Origin`), então o site consulta as APIs direto do navegador, sem servidor próprio.
- GPS no site: `navigator.geolocation` + geocodificação reversa do OpenStreetMap (Nominatim, uso leve: uma consulta por toque no botão) + cruzamento com a lista do IBGE embutida (`web/data/municipios.json`, 5.571 municípios, 164 KB).
- O mapa (A4) passa a ser web (Leaflet + OpenStreetMap) em vez de osmdroid.
- Notificações e widget **não aparecem na prévia do Claude**. Só funcionam no celular.
- O repositório do GitHub Pages é público, mas não contém segredos: as APIs são abertas.

## Alternativas descartadas
- Expo + OTA: exige conta Expo, tem limites no plano grátis e um ferramental maior.
- APK com autoatualização: o Android pede confirmação a cada versão e o app não abre no Claude.
