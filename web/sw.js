// Nimbus: guarda as telas no celular para o app abrir na hora, mesmo sem internet.
// Os dados do tempo não passam por aqui: o app.js já guarda a última previsão no próprio aparelho.
// A cada versão publicada, VERSAO muda junto com o app.js (o nome do cache novo descarta o antigo).
const VERSAO = "0.12.0";
const CACHE = `nimbus-${VERSAO}`;
const FUNDOS = ["dia", "noite"].flatMap((p) =>
  ["ensolarado", "parcial", "nublado", "chuvoso", "chuva-forte", "tempestade", "granizo", "neblina", "neve", "geada"].map((c) => `fundos/${p}-${c}.webp`));
const ESSENCIAIS = [
  "./", `app.js?v=${VERSAO}`, `extras.js?v=${VERSAO}`, `radar.js?v=${VERSAO}`, `mais.js?v=${VERSAO}`, `style.css?v=${VERSAO}`,
  "data/municipios.json", "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css", ...FUNDOS,
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ESSENCIAIS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((nomes) => Promise.all(nomes.filter((n) => n.startsWith("nimbus-") && n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

// Rede com limite de tempo: com sinal fraco, não deixa a tela em branco esperando.
function comPrazo(promessa, ms) {
  return new Promise((ok, erro) => {
    const t = setTimeout(() => erro(new Error("demorou")), ms);
    promessa.then((r) => { clearTimeout(t); ok(r); }, (e) => { clearTimeout(t); erro(e); });
  });
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;   // APIs e mapas: direto na rede
  if (url.searchParams.has("nv")) return;                                    // conferência de versão nova: sempre rede

  // A página: rede primeiro (revalidando o cache do navegador), e a cópia guardada se a rede falhar.
  if (req.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith("index.html")) {
    e.respondWith((async () => {
      try {
        const r = await comPrazo(fetch(req, { cache: "no-cache" }), 4000);
        if (r.ok) (await caches.open(CACHE)).put("./", r.clone());
        return r;
      } catch {
        return (await caches.match("./")) || Response.error();
      }
    })());
    return;
  }

  // Arquivos: o guardado na hora; se não tiver, busca e guarda.
  e.respondWith((async () => {
    const guardado = await caches.match(req);
    if (guardado) return guardado;
    const r = await fetch(req);
    if (r.ok) (await caches.open(CACHE)).put(req, r.clone());
    return r;
  })());
});
