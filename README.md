# Nimbus

App de previsão do tempo (antes chamado Precisão do Tempo; a pasta e o endereço do site mantêm o nome antigo).

App Android de previsão do tempo e avisos meteorológicos com dados oficiais do [INMET](https://portal.inmet.gov.br).

- `web/`: as telas (HTML/CSS/JS), publicadas no GitHub Pages em https://bobnunes.github.io/precisao-do-tempo/
- `app/`: a casca Android (WebView) que carrega as telas; publicar o site atualiza o app sem reinstalar
- `docs/`: requisitos, decisões e resultados de cada fase

Prévia local: `node tools/serve.mjs` e abra http://127.0.0.1:5173
