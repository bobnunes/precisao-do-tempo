# Fase 0 — Acesso à API do INMET

Data: 15/12/2026

## Resultado: o acesso funciona fora do navegador

| Cliente | `/avisos/ativos` |
|---|---|
| curl com User-Agent padrão (`curl/x`) | Conexão reiniciada (bloqueado) |
| curl com UA `okhttp/4.12.0` (o cliente HTTP do Android) | 200 |
| curl com UA de navegador Android | 200 |
| Node `fetch` (UA padrão e okhttp) | 200 |
| PowerShell `Invoke-WebRequest` | 200 |
| curl forçando TLS 1.2 | Falha. O servidor exige TLS 1.3 ou UA diferente; irrelevante para o Android 10+. |

Conclusão: o INMET bloqueia apenas o User-Agent padrão do curl. O app vai enviar um UA próprio (`PrecisaoDoTempo/1.0 (Android)`) via OkHttp. `/previsao/{geocode}` também respondeu 200 com UA okhttp.

## Formato dos avisos (`/avisos/ativos`)
- O JSON traz duas listas: `hoje` e `futuro`. Em 15/12 havia 5 avisos em `hoje` e 8 em `futuro`, o que atende o A2.
- Campos úteis: `id_aviso`, `descricao`, `severidade`, `id_severidade`, `aviso_cor`, `inicio`, `fim`, `riscos`, `instrucoes`, `poligono` (GeoJSON em string), `municipios` e **`geocodes`** (códigos IBGE dos municípios atingidos).
- **Simplificação:** com `geocodes`, saber se um aviso atinge a cidade é uma busca na lista. Não é preciso calcular ponto em polígono. O polígono fica só para o mapa (A4).
- A resposta completa tem cerca de 690 KB por causa dos polígonos e listas de municípios. A checagem em segundo plano precisa respeitar isso: a cada 30 min, isso dá ~33 MB por dia em dados móveis. Avaliar um intervalo maior ou checar só no Wi-Fi como opção nas configurações.

## Formato da previsão (`/previsao/{geocode}`)
- Os dias vêm por data (`dd/mm/aaaa`). Os primeiros dias trazem `manha`, `tarde` e `noite`; cada período tem `resumo`, `temp_max`, `temp_min`, `dir_vento`, `int_vento`, `cod_icone` e `icone` (PNG em base64).

## Dependências externas além do INMET
- Lista de municípios para busca por nome: API de localidades do IBGE (`servicodados.ibge.gov.br`), ou um arquivo embutido no app (~5.570 municípios).
- GPS para município: o `Geocoder` do Android devolve cidade e UF, que depois são cruzadas com a lista do IBGE.

## Ambiente de build (instalado em 15/12/2026)
- Android SDK em `D:\Android\Sdk`: platform-tools 37.0.3, platforms android-36, 37.0 e 37.1, build-tools 36.1.0. Ferramentas de linha de comando 17093898, com SHA-1 conferido contra o repositório do Google.
- Gradle 9.9.4 via wrapper (SHA-256 conferido), AGP 9.5.3, Kotlin 2.5.0, Compose BOM 2026.12.00 (exige compileSdk 37.1), OkHttp 5.5.1. JDK Temurin 25.
- **O Avast intercepta HTTPS** e assina com a raiz "Avast Web/Mail Shield Root", que o Windows conhece e o Java não. Sem ajuste, todo download do Gradle falha com `PKIX path building failed`. A solução é usar o repositório de certificados do Windows (`-Djavax.net.ssl.trustStoreType=Windows-ROOT`), já configurado em `gradle.properties`. Para o wrapper, também é preciso definir `GRADLE_OPTS` com o mesmo valor. Nenhuma verificação de certificado foi desligada.
- Compilar:
  ```
  $env:JAVA_HOME="C:\Program Files\Eclipse Adoptium\jdk-25.0.5.8-hotspot"; $env:GRADLE_OPTS="-Djavax.net.ssl.trustStoreType=Windows-ROOT"; .\gradlew.bat assembleRelease   # APK em app\build\outputs\apk\release
  ```

## APK de teste
`dist/PrecisaoDoTempo-fase0.apk` (release minificado com R8, assinado com a chave de debug). A tela tem um campo para o código IBGE (padrão: São Paulo, 3550308) e o botão **Testar**, que mostra:
- a previsão: HTTP, número de dias, resumo e temperaturas por dia
- os avisos: HTTP, tempo, tamanho, total hoje/futuro e quais atingem o município (pela lista `geocodes`)

**Critério de aceite da Fase 0:** no celular, Testar mostra `HTTP 200` nas duas consultas. **Situação: aguardando o teste no aparelho.** Não há emulador nesta máquina, então o teste no Android ainda não foi feito. Pelo PC, com o mesmo User-Agent, as consultas deram 200.
