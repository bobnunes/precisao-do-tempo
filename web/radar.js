"use strict";
// Tela de radar de chuva.
// Passado (últimas 2 h, de 10 em 10 min): radar real do RainViewer.
// Futuro (próximas horas): previsão do Open-Meteo em grade, desenhada com a mesma escala de cores do radar.
// Usa de app.js: $, esc, cidade, coordenadas, OPEN_METEO.

const RAINVIEWER = "https://api.rainviewer.com/public/weather-maps.json";
const RADAR_ZOOM_MAX = 7;       // limite do radar gratuito; acima disso o mapa amplia a imagem do zoom 7
const PREV_HORAS = 8;           // quadros de previsão
const GRADE = { linhas: 21, colunas: 15, passo: 0.35 };  // ~3,5° x 2,5° em volta do centro: cobre a tela no zoom 7
const PREV_VALIDADE = 30 * 60 * 1000;                      // a previsão é refeita de hora em hora; guarda 30 min

// Escala "Universal Blue" do RainViewer, convertida de dBZ para mm/h (Marshall-Palmer, Z = 200·R^1,6).
const ESCALA = [
  [0.2, [0x88, 0xdd, 0xee]], [0.6, [0x00, 0xa3, 0xe0]], [1.3, [0x00, 0x77, 0xaa]], [2.7, [0x00, 0x55, 0x88]],
  [5.6, [0xff, 0xee, 0x00]], [11.5, [0xff, 0xaa, 0x00]], [24, [0xff, 0x44, 0x00]], [49, [0xc1, 0x00, 0x00]],
];

const CHUVA_MIN = 0.05;          // abaixo disso não desenha; entre isso e 0,6 mm a mancha vai ganhando cor aos poucos
const radar = {
  mapa: null, quadros: [], atual: 0, tocando: null, carregou: false,
  previsaoCentro: null, previsaoCamadas: [], buscandoPrevisao: false,
};

// ---------- abrir e fechar (pelo endereço #radar, para o botão Voltar do celular funcionar) ----------
function abrirRadar() { if (location.hash !== "#radar") location.hash = "radar"; }
// Se o radar foi aberto de dentro do app, Voltar desfaz a navegação; se o app já abriu nele, só tira o #radar.
let radarVeioDoApp = false;
function fecharRadar() {
  if (location.hash !== "#radar") return;
  if (radarVeioDoApp) history.back();
  else { history.replaceState(null, "", location.pathname + location.search); aoMudarEndereco(); }
}

async function aoMudarEndereco() {
  const tela = $("tela-radar");
  const aberto = location.hash === "#radar";
  tela.hidden = !aberto;
  document.body.classList.toggle("radar-aberto", aberto);
  if (!aberto) { pausar(); return; }
  const c = cidade || ler(CHAVE_CIDADE, null);
  $("radar-cidade").textContent = c ? `${c.nome} · ${c.uf}` : "";
  try {
    await carregarLeaflet();
    await montarRadar();
  } catch (e) {
    avisoRadar("Não consegui abrir o mapa. Confira a conexão e tente de novo.");
  }
}

function carregarLeaflet() {
  if (window.L) return Promise.resolve();
  return new Promise((ok, falha) => {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = "vendor/leaflet/leaflet.css";
    document.head.appendChild(css);
    const js = document.createElement("script");
    js.src = "vendor/leaflet/leaflet.js";
    js.onload = ok; js.onerror = falha;
    document.head.appendChild(js);
  });
}

function avisoRadar(msg) {
  const el = $("radar-aviso");
  el.textContent = msg || "";
  el.hidden = !msg;
}

// ---------- mapa ----------
async function montarRadar() {
  let centro = [-15.8, -47.9];
  const atual = cidade || ler(CHAVE_CIDADE, null);
  try { if (atual) { const c = await coordenadas(atual); centro = [c.lat, c.lon]; } } catch { /* fica no Brasil */ }

  if (!radar.mapa) {
    radar.mapa = L.map("radar-mapa", { zoomControl: false, attributionControl: true, minZoom: 4, maxZoom: 10 })
      .setView(centro, RADAR_ZOOM_MAX);
    radar.mapa.attributionControl.setPrefix(false);
    // Mapa cinza-escuro da Esri: gratuito, sem chave (o CARTO passou a exigir chave).
    const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas";
    L.tileLayer(`${ESRI}/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, {
      maxZoom: 16, attribution: "Mapa © Esri, HERE, Garmin, © OpenStreetMap",
    }).addTo(radar.mapa);
    // nomes das cidades por cima da chuva
    radar.mapa.createPane("rotulos");
    radar.mapa.getPane("rotulos").style.zIndex = 650;
    radar.mapa.getPane("rotulos").style.pointerEvents = "none";
    L.tileLayer(`${ESRI}/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`, {
      maxZoom: 16, pane: "rotulos",
    }).addTo(radar.mapa);
    radar.mapa.on("moveend", conferirAreaDaPrevisao);
  } else {
    radar.mapa.invalidateSize();
    radar.mapa.setView(centro, radar.mapa.getZoom());
  }

  if (radar.marcador) radar.marcador.remove();
  radar.marcador = L.circleMarker(centro, {
    radius: 7, color: "#fff", weight: 2.5, fillColor: "#ffbf69", fillOpacity: 1, pane: "rotulos",
  }).addTo(radar.mapa);

  // Recarrega os quadros se já passaram 5 minutos (o radar novo sai a cada 10).
  if (!radar.carregou || Date.now() - radar.carregou > 5 * 60 * 1000) await carregarQuadros(centro);
}

async function carregarQuadros(centro) {
  avisoRadar("Carregando o radar…");
  pausar();
  for (const q of radar.quadros) q.camada?.remove();   // remove de um mapa só se estiver nele
  radar.quadros = [];

  const [radarRes, prevRes] = await Promise.allSettled([
    fetch(RAINVIEWER, { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
    previsaoEmGrade(centro[0], centro[1]),
  ]);

  if (radarRes.status === "fulfilled") {
    const j = radarRes.value;
    for (const f of j.radar?.past || []) {
      // Imagens de 512 px (4 vezes menos pedidos que as de 256). O RainViewer recusa pedidos demais (erro 429),
      // então a camada só entra no mapa quando o momento dela está perto de aparecer (ver prepararVizinhos).
      const camada = L.tileLayer(`${j.host}${f.path}/512/{z}/{x}/{y}/2/1_1.png`, {
        opacity: 0, tileSize: 512, zoomOffset: -1, maxNativeZoom: RADAR_ZOOM_MAX + 1, maxZoom: 10, zIndex: 10,
        attribution: '<a href="https://www.rainviewer.com/" target="_blank" rel="noopener">RainViewer</a>',
      });
      radar.quadros.push({ tipo: "radar", t: f.time * 1000, camada });
    }
  }
  const agora = Math.max(0, radar.quadros.length - 1);

  if (prevRes.status === "fulfilled") {
    radar.previsaoCentro = centro;
    radar.quadros.push(...quadrosDePrevisao(prevRes.value));
  }

  radar.carregou = Date.now();
  if (!radar.quadros.length) { avisoRadar("Radar e previsão indisponíveis agora. Tente de novo em alguns minutos."); return; }
  avisoRadar(
    radarRes.status === "rejected" ? "Radar indisponível agora; mostrando só a previsão."
      : prevRes.status === "rejected" ? "Previsão indisponível agora; mostrando só o radar." : "");
  montarLinhaDoTempo(agora);
}

// ---------- previsão em grade (Open-Meteo) ----------
const cacheGrade = new Map();   // "lat,lon" arredondados -> {quando, dados}
async function previsaoEmGrade(lat0, lon0) {
  lat0 = Math.round(lat0 * 10) / 10; lon0 = Math.round(lon0 * 10) / 10;
  const chave = `${lat0},${lon0}`;
  const guardada = cacheGrade.get(chave);
  if (guardada && Date.now() - guardada.quando < PREV_VALIDADE) return guardada.dados;
  const { linhas, colunas, passo } = GRADE;
  const lats = [], lons = [];
  for (let i = 0; i < linhas; i++) for (let k = 0; k < colunas; k++) {
    lats.push((lat0 + (i - (linhas - 1) / 2) * passo).toFixed(2));
    lons.push((lon0 + (k - (colunas - 1) / 2) * passo).toFixed(2));
  }
  const url = `${OPEN_METEO}?latitude=${lats}&longitude=${lons}&hourly=precipitation&forecast_hours=${PREV_HORAS + 1}&timezone=UTC`;
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const pontos = await r.json();
  const horas = pontos[0].hourly.time.map((s) => Date.parse(s + "Z"));
  // valores[h][linha][coluna]; a linha 0 é a do sul
  const valores = horas.map((_, h) => Array.from({ length: linhas }, (_, i) =>
    Array.from({ length: colunas }, (_, k) => pontos[i * colunas + k].hourly.precipitation[h] ?? 0)));
  const sul = lat0 - (linhas - 1) / 2 * passo, norte = lat0 + (linhas - 1) / 2 * passo;
  const oeste = lon0 - (colunas - 1) / 2 * passo, leste = lon0 + (colunas - 1) / 2 * passo;
  const dados = { horas, valores, limites: [[sul, oeste], [norte, leste]] };
  cacheGrade.set(chave, { quando: Date.now(), dados });
  return dados;
}

// O valor da hora H é a chuva que cai entre H-1 e H. A primeira hora já começou (o radar cobre), então fica de fora.
function quadrosDePrevisao(p) {
  for (const c of radar.previsaoCamadas) c.remove();
  radar.previsaoCamadas = [];
  const quadros = [];
  p.horas.forEach((t, h) => {
    if (h === 0) return;
    const camada = L.imageOverlay(desenharGrade(p.valores[h]), p.limites, { opacity: 0, zIndex: 10, interactive: false,
      attribution: '<a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>' }).addTo(radar.mapa);
    radar.previsaoCamadas.push(camada);
    quadros.push({ tipo: "previsao", t, camada });
  });
  return quadros;
}

// Cor contínua entre os degraus da escala (em escala logarítmica), para a mancha não ficar em faixas.
function corDaChuva(mm) {
  if (mm < CHUVA_MIN) return null;
  if (mm <= ESCALA[0][0]) return ESCALA[0][1];
  for (let i = 1; i < ESCALA.length; i++) {
    const [l1, c1] = ESCALA[i];
    if (mm <= l1) {
      const [l0, c0] = ESCALA[i - 1];
      const f = Math.log(mm / l0) / Math.log(l1 / l0);
      return c0.map((v, k) => Math.round(v + (c1[k] - v) * f));
    }
  }
  return ESCALA[ESCALA.length - 1][1];
}

// Interpola a grade (bilinear) numa imagem e desbota as bordas, para virar "mancha" de chuva.
function desenharGrade(v) {
  const L_ = v.length, C = v[0].length;
  const larg = (C - 1) * 14, alt = (L_ - 1) * 14;
  const tela = document.createElement("canvas");
  tela.width = larg; tela.height = alt;
  const ctx = tela.getContext("2d");
  const img = ctx.createImageData(larg, alt);
  for (let y = 0; y < alt; y++) {
    const gi = (alt - 1 - y) / (alt - 1) * (L_ - 1);    // imagem de cima para baixo = norte para sul
    const i0 = Math.min(Math.floor(gi), L_ - 2), fi = gi - i0;
    for (let x = 0; x < larg; x++) {
      const gk = x / (larg - 1) * (C - 1);
      const k0 = Math.min(Math.floor(gk), C - 2), fk = gk - k0;
      const mm = v[i0][k0] * (1 - fi) * (1 - fk) + v[i0][k0 + 1] * (1 - fi) * fk
               + v[i0 + 1][k0] * fi * (1 - fk) + v[i0 + 1][k0 + 1] * fi * fk;
      const cor = corDaChuva(mm);
      if (!cor) continue;
      // some suavemente em direção às bordas, num formato oval (sem "quadrado" visível)
      const dx = (x / (larg - 1)) * 2 - 1, dy = (y / (alt - 1)) * 2 - 1;
      const r = Math.sqrt(dx * dx + dy * dy);
      const borda = r < 0.62 ? 1 : Math.max(0, 1 - (r - 0.62) / 0.38);
      // chuva fraca mais transparente, como no radar
      const forca = Math.min(1, Math.log(mm / CHUVA_MIN) / Math.log(0.6 / CHUVA_MIN));
      const p = (y * larg + x) * 4;
      img.data[p] = cor[0]; img.data[p + 1] = cor[1]; img.data[p + 2] = cor[2];
      img.data[p + 3] = Math.round(255 * borda * borda * forca);
    }
  }
  ctx.putImageData(img, 0, 0);
  return tela.toDataURL("image/png");
}

// Se o mapa for arrastado para longe, busca a previsão em volta do novo centro.
let esperaArraste = null;
function conferirAreaDaPrevisao() {
  if (!radar.previsaoCentro || radar.buscandoPrevisao) return;
  const c = radar.mapa.getCenter();
  const longe = Math.abs(c.lat - radar.previsaoCentro[0]) > GRADE.linhas * GRADE.passo * 0.3
             || Math.abs(c.lng - radar.previsaoCentro[1]) > GRADE.colunas * GRADE.passo * 0.3;
  if (!longe) return;
  clearTimeout(esperaArraste);
  esperaArraste = setTimeout(async () => {
    radar.buscandoPrevisao = true;
    try {
      const centro = [c.lat, c.lng];
      const p = await previsaoEmGrade(centro[0], centro[1]);
      const estava = radar.quadros[radar.atual];
      const doRadar = radar.quadros.filter((q) => q.tipo === "radar");
      radar.previsaoCentro = centro;
      radar.quadros = [...doRadar, ...quadrosDePrevisao(p)];
      const i = estava?.tipo === "previsao"
        ? radar.quadros.findIndex((q) => q.t === estava.t) : radar.quadros.indexOf(estava);
      montarLinhaDoTempo(Math.max(0, i), true);
    } catch { /* mantém a previsão anterior */ }
    radar.buscandoPrevisao = false;
  }, 700);
}

// ---------- linha do tempo ----------
function montarLinhaDoTempo(inicio, manterPlay = false) {
  const n = radar.quadros.length;
  const barra = $("radar-barra");
  barra.max = n - 1;
  const nRadar = radar.quadros.filter((q) => q.tipo === "radar").length;
  // parte do radar e parte da previsão com cores diferentes no trilho
  const corte = n > 1 ? ((nRadar - 1) / (n - 1)) * 100 : 100;
  barra.style.setProperty("--corte", `${corte}%`);
  $("radar-trilho-rotulos").innerHTML = nRadar && n > nRadar
    ? `<span>Radar · 2 h atrás</span><span style="left:${corte}%">agora</span><span>Previsão · ${n - nRadar} h</span>`
    : nRadar ? `<span>Radar · 2 h atrás</span><span></span><span>agora</span>` : `<span>Previsão</span><span></span><span></span>`;
  const tocava = radar.tocando;
  mostrarQuadro(inicio, true);
  if (manterPlay && tocava) tocar();
}

function mostrarQuadro(i, forcar = false) {
  const q = radar.quadros;
  if (!q.length) return;
  i = (i + q.length) % q.length;
  if (!forcar && i === radar.atual) return;
  prepararVizinhos(i);
  q.forEach((x, k) => x.camada.setOpacity(k === i && radar.camada !== "temperatura" && radar.camada !== "vento" ? (x.tipo === "radar" ? 0.85 : 0.8) : 0));
  radar.atual = i;
  $("radar-barra").value = i;

  const x = q[i];
  const hora = new Date(x.t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  const dif = Math.round((x.t - Date.now()) / 60000);
  let rel;
  if (x.tipo === "radar") rel = dif > -12 ? "agora" : `há ${-dif < 60 ? `${-dif} min` : `${Math.floor(-dif / 60)} h ${String(-dif % 60).padStart(2, "0")}`}`;
  else rel = `daqui a ${Math.max(1, Math.round(dif / 60))} h`;
  $("radar-hora").textContent = x.tipo === "previsao" ? `até ${hora}` : hora;
  $("radar-rel").textContent = rel;
  const tipo = $("radar-tipo");
  tipo.textContent = x.tipo === "radar" ? "Radar" : "Previsão";
  tipo.className = `radar-tipo ${x.tipo}`;
}

// No mapa ficam só as camadas de radar do momento mostrado, do anterior e dos dois seguintes:
// assim a animação não engasga e, ao mexer no mapa, só essas quatro baixam imagens novas.
function prepararVizinhos(i) {
  const q = radar.quadros, n = q.length;
  const perto = new Set([i - 1, i, i + 1, i + 2].map((k) => (k + n) % n));
  q.forEach((x, k) => {
    if (x.tipo !== "radar") return;
    const noMapa = radar.mapa.hasLayer(x.camada);
    if (perto.has(k) && !noMapa) x.camada.addTo(radar.mapa);
    else if (!perto.has(k) && noMapa) x.camada.remove();
  });
}

function tocar() {
  pausar();
  const passo = () => {
    const prox = radar.atual + 1;
    const fim = prox >= radar.quadros.length;
    mostrarQuadro(fim ? 0 : prox);
    // pausa maior no "agora" e no último quadro; a previsão (de hora em hora) anda mais devagar
    const q = radar.quadros[radar.atual];
    const ehAgora = q.tipo === "radar" && radar.quadros[radar.atual + 1]?.tipo !== "radar";
    radar.tocando = setTimeout(passo, fim ? 900 : ehAgora || radar.atual === radar.quadros.length - 1 ? 1600 : q.tipo === "previsao" ? 1000 : 450);
  };
  radar.tocando = setTimeout(passo, 300);
  $("radar-play").classList.add("tocando");
  $("radar-play").setAttribute("aria-label", "Pausar");
}

function pausar() {
  clearTimeout(radar.tocando);
  radar.tocando = null;
  $("radar-play")?.classList.remove("tocando");
  $("radar-play")?.setAttribute("aria-label", "Animar");
}

function ligarRadar() {
  window.addEventListener("hashchange", () => { radarVeioDoApp = location.hash === "#radar"; aoMudarEndereco(); });
  $("radar-voltar").addEventListener("click", fecharRadar);
  $("radar-play").addEventListener("click", () => (radar.tocando ? pausar() : tocar()));
  $("radar-barra").addEventListener("input", (e) => { pausar(); mostrarQuadro(Number(e.target.value)); });
  $("radar-centro").addEventListener("click", () => radar.marcador && radar.mapa.setView(radar.marcador.getLatLng(), RADAR_ZOOM_MAX));
  if (location.hash === "#radar") aoMudarEndereco();
}

ligarRadar();

// =====================================================================================
// v0.12.0: camadas de temperatura e vento (Open-Meteo, agora) e raios (satélite GOES-19).
// =====================================================================================
// 11 x 9 pontos (~6° x 4,8°). A Open-Meteo conta cada ponto como uma consulta (limite de 600 por minuto),
// então a grade é bem menor que a da chuva; com a interpolação, o mapa continua suave.
const CAMPO = { linhas: 11, colunas: 9, passo: 0.6 };
const ESCALA_TEMP = [[0, [91, 108, 240]], [10, [77, 159, 239]], [18, [111, 207, 151]], [24, [255, 209, 102]], [30, [255, 138, 61]], [36, [224, 64, 94]]];
const ESCALA_VENTO = [[0, [77, 159, 239]], [10, [111, 207, 151]], [20, [255, 209, 102]], [35, [255, 138, 61]], [55, [224, 64, 94]]];
const corNaEscala = (esc, v) => {
  if (v <= esc[0][0]) return esc[0][1];
  for (let i = 1; i < esc.length; i++) if (v <= esc[i][0]) {
    const [v0, c0] = esc[i - 1], [v1, c1] = esc[i], f = (v - v0) / (v1 - v0);
    return c0.map((x, k) => Math.round(x + (c1[k] - x) * f));
  }
  return esc.at(-1)[1];
};
radar.camada = "chuva";
radar.campo = null;       // {centro, dados}
radar.campoCamadas = [];

async function campoEmGrade(lat0, lon0) {
  lat0 = Math.round(lat0 * 10) / 10; lon0 = Math.round(lon0 * 10) / 10;
  const chave = `campo:${lat0},${lon0}`;
  const guardada = cacheGrade.get(chave);
  if (guardada && Date.now() - guardada.quando < 20 * 60000) return guardada.dados;
  const { linhas, colunas, passo } = CAMPO;
  const lats = [], lons = [];
  for (let i = 0; i < linhas; i++) for (let k = 0; k < colunas; k++) {
    lats.push((lat0 + (i - (linhas - 1) / 2) * passo).toFixed(2));
    lons.push((lon0 + (k - (colunas - 1) / 2) * passo).toFixed(2));
  }
  const r = await fetch(`${OPEN_METEO}?latitude=${lats}&longitude=${lons}&current=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m&timezone=UTC`, { cache: "no-store" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const pts = await r.json();
  const grade = (campo) => Array.from({ length: linhas }, (_, i) => Array.from({ length: colunas }, (_, k) => pts[i * colunas + k].current?.[campo] ?? null));
  const dados = {
    temp: grade("temperature_2m"), vento: grade("wind_speed_10m"), direcao: grade("wind_direction_10m"), rajada: grade("wind_gusts_10m"),
    lat: (i) => lat0 + (i - (linhas - 1) / 2) * passo, lon: (k) => lon0 + (k - (colunas - 1) / 2) * passo,
    limites: [[lat0 - (linhas - 1) / 2 * passo, lon0 - (colunas - 1) / 2 * passo], [lat0 + (linhas - 1) / 2 * passo, lon0 + (colunas - 1) / 2 * passo]],
    quando: Date.parse(pts[0].current?.time + "Z") || Date.now(),
  };
  cacheGrade.set(chave, { quando: Date.now(), dados });
  return dados;
}

// Mesma interpolação da chuva, com cor contínua e bordas que somem aos poucos.
function desenharCampo(v, escala) {
  const L_ = v.length, C = v[0].length, larg = (C - 1) * 12, alt = (L_ - 1) * 12;
  const tela = document.createElement("canvas");
  tela.width = larg; tela.height = alt;
  const ctx = tela.getContext("2d"), img = ctx.createImageData(larg, alt);
  const val = (i, k) => v[i][k] ?? v[Math.min(i + 1, L_ - 1)][k] ?? v[i][Math.min(k + 1, C - 1)] ?? 0;
  for (let y = 0; y < alt; y++) {
    const gi = (alt - 1 - y) / (alt - 1) * (L_ - 1), i0 = Math.min(Math.floor(gi), L_ - 2), fi = gi - i0;
    for (let x = 0; x < larg; x++) {
      const gk = x / (larg - 1) * (C - 1), k0 = Math.min(Math.floor(gk), C - 2), fk = gk - k0;
      const s = val(i0, k0) * (1 - fi) * (1 - fk) + val(i0, k0 + 1) * (1 - fi) * fk + val(i0 + 1, k0) * fi * (1 - fk) + val(i0 + 1, k0 + 1) * fi * fk;
      const cor = corNaEscala(escala, s);
      const dx = (x / (larg - 1)) * 2 - 1, dy = (y / (alt - 1)) * 2 - 1, r = Math.max(Math.abs(dx), Math.abs(dy));
      const borda = r < 0.8 ? 1 : Math.max(0, 1 - (r - 0.8) / 0.2);
      const p = (y * larg + x) * 4;
      img.data[p] = cor[0]; img.data[p + 1] = cor[1]; img.data[p + 2] = cor[2]; img.data[p + 3] = Math.round(150 * borda);
    }
  }
  ctx.putImageData(img, 0, 0);
  return tela.toDataURL("image/png");
}

function limparCampo() { for (const c of radar.campoCamadas) c.remove(); radar.campoCamadas = []; }

async function mostrarCampo() {
  const tipo = radar.camada;
  const c = radar.mapa.getCenter();
  avisoRadar(tipo === "temperatura" ? "Carregando a temperatura…" : "Carregando o vento…");
  let d;
  try { d = await campoEmGrade(c.lat, c.lng); } catch { avisoRadar("Não consegui carregar essa camada agora. Tente de novo em alguns minutos."); return; }
  if (radar.camada !== tipo) return;
  avisoRadar("");
  limparCampo();
  radar.campo = { centro: [c.lat, c.lng], dados: d };
  const atrib = '<a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>';
  const valores = tipo === "temperatura" ? d.temp : d.vento;
  radar.campoCamadas.push(L.imageOverlay(desenharCampo(valores, tipo === "temperatura" ? ESCALA_TEMP : ESCALA_VENTO), d.limites,
    { opacity: 0.75, zIndex: 9, interactive: false, attribution: atrib }).addTo(radar.mapa));
  // um rótulo por ponto da grade (menos a borda, que some aos poucos)
  for (let i = 1; i < CAMPO.linhas - 1; i++) for (let k = 1; k < CAMPO.colunas - 1; k++) {
    const pos = [d.lat(i), d.lon(k)];
    let html;
    if (tipo === "temperatura") {
      if (d.temp[i][k] == null) continue;
      html = `<span class="campo-temp">${Math.round(d.temp[i][k])}°</span>`;
    } else {
      if (d.vento[i][k] == null) continue;
      html = `<span class="campo-vento"><svg viewBox="0 0 24 24" style="transform:rotate(${(d.direcao[i][k] + 180) % 360}deg)"><path d="M12 20V5M6.5 10.5 12 5l5.5 5.5"/></svg><b>${Math.round(d.vento[i][k])}</b></span>`;
    }
    radar.campoCamadas.push(L.marker(pos, { pane: "rotulos", interactive: false, keyboard: false,
      icon: L.divIcon({ className: "campo-rotulo", html, iconSize: [44, 32], iconAnchor: [22, 16] }) }).addTo(radar.mapa));
  }
  const hora = new Date(d.quando).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  $("radar-info").innerHTML = tipo === "temperatura"
    ? `<div class="info-topo"><strong>Temperatura agora</strong><small>modelo das ${hora}</small></div>
       <div class="legenda-cores campo-temp-esc"></div><div class="legenda-rotulos"><span>0°</span><span>10°</span><span>18°</span><span>24°</span><span>30°</span><span>36°</span></div>`
    : `<div class="info-topo"><strong>Vento agora</strong><small>km/h · modelo das ${hora}</small></div>
       <div class="legenda-cores campo-vento-esc"></div><div class="legenda-rotulos"><span>calmo</span><span>10</span><span>20</span><span>35</span><span>55+</span></div>
       <small class="info-nota">A seta aponta para onde o vento sopra.</small>`;
}

function escolherCamada(nome) {
  radar.camada = nome;
  document.querySelectorAll(".radar-camadas [data-camada]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.camada === nome)));
  const tela = $("tela-radar");
  tela.classList.toggle("modo-campo", nome !== "chuva");
  $("radar-titulo-texto").textContent = nome === "chuva" ? "Radar de chuva" : nome === "temperatura" ? "Temperatura" : "Vento";
  if (nome === "chuva") {
    limparCampo();
    $("radar-info").hidden = true;
    avisoRadar("");
    mostrarQuadro(radar.atual, true);
  } else {
    pausar();
    // fora da chuva, as camadas do radar saem do mapa para não baixarem imagens à toa
    radar.quadros.forEach((q) => (q.tipo === "radar" ? q.camada.remove() : q.camada.setOpacity(0)));
    $("radar-info").hidden = false;
    mostrarCampo();
  }
}

// Se o mapa for arrastado para longe, refaz a camada em volta do novo centro.
let esperaCampo = null;
function conferirAreaDoCampo() {
  if (radar.camada === "chuva" || !radar.campo) return;
  const c = radar.mapa.getCenter();
  const longe = Math.abs(c.lat - radar.campo.centro[0]) > CAMPO.linhas * CAMPO.passo * 0.25
             || Math.abs(c.lng - radar.campo.centro[1]) > CAMPO.colunas * CAMPO.passo * 0.25;
  if (!longe) return;
  clearTimeout(esperaCampo);
  esperaCampo = setTimeout(mostrarCampo, 600);
}

// ---------- raios: Geostationary Lightning Mapper do GOES-19 (NOAA, dados públicos) ----------
// Arquivos de 20 em 20 segundos com os raios (flashes) de todo o continente; lemos os últimos 10 minutos.
const GLM = "https://noaa-goes19.s3.amazonaws.com";
const RAIOS_JANELA = 10 * 60000;
const raios = { ligado: false, arquivos: new Map(), timer: null, grupo: null, pintor: null, carregando: false };

function carregarLeitorHdf5() {
  if (window.hdf5) return Promise.resolve();
  return new Promise((ok, falha) => {
    const js = document.createElement("script");
    js.src = "vendor/jsfive/hdf5.js";
    js.onload = ok; js.onerror = falha;
    document.head.appendChild(js);
  });
}

// "..._s20263520200000_..." = ano 2026, dia 352 do ano, 02:00:00.0 UTC
function horaDoArquivo(chave) {
  const m = /_s(\d{4})(\d{3})(\d{2})(\d{2})(\d{2})/.exec(chave);
  return m ? Date.UTC(Number(m[1]), 0, 1) + (Number(m[2]) - 1) * 864e5 + Number(m[3]) * 36e5 + Number(m[4]) * 6e4 + Number(m[5]) * 1e3 : 0;
}
async function listarArquivosGLM(desde) {
  const horas = new Set();
  for (let t = desde; t <= Date.now() + 36e5; t += 36e5) {
    const d = new Date(Math.min(t, Date.now()));
    const dia = Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5) + 1;
    horas.add(`GLM-L2-LCFA/${d.getUTCFullYear()}/${String(dia).padStart(3, "0")}/${String(d.getUTCHours()).padStart(2, "0")}/`);
  }
  const chaves = [];
  for (const prefixo of horas) {
    const r = await fetch(`${GLM}/?list-type=2&prefix=${prefixo}`, { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const xml = await r.text();
    for (const m of xml.matchAll(/<Key>([^<]+\.nc)<\/Key>/g)) chaves.push(m[1]);
  }
  return chaves.filter((k) => horaDoArquivo(k) >= desde);
}

// Lê latitude e longitude de cada raio de um arquivo (NetCDF4 = HDF5).
function lerVariavel(arq, nome) {
  const v = arq.get(nome);
  const a = v.attrs || {};
  const esc = Number(a.scale_factor ?? 1), soma = Number(a.add_offset ?? 0), vazio = a._FillValue;
  const sem = a._Unsigned === "true";
  return Array.from(v.value, (x) => (vazio != null && x === Number(vazio) ? null : (sem && x < 0 ? x + 65536 : x) * esc + soma));
}
async function baixarArquivoGLM(chave) {
  const r = await fetch(`${GLM}/${chave}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const arq = new hdf5.File(await r.arrayBuffer(), chave);
  const lat = lerVariavel(arq, "flash_lat"), lon = lerVariavel(arq, "flash_lon");
  let qual = null;
  try { qual = arq.get("flash_quality_flag").value; } catch { /* arquivo sem o campo */ }
  const pts = [];
  for (let i = 0; i < lat.length; i++) if (lat[i] != null && lon[i] != null && (!qual || qual[i] === 0)) pts.push([lat[i], lon[i]]);
  return { t: horaDoArquivo(chave), pts };
}

async function atualizarRaios() {
  if (!raios.ligado || raios.carregando) return;
  raios.carregando = true;
  try {
    await carregarLeitorHdf5();
    const desde = Date.now() - RAIOS_JANELA;
    const chaves = await listarArquivosGLM(desde);
    for (const [k, v] of raios.arquivos) if (v.t < desde) raios.arquivos.delete(k);
    const novas = chaves.filter((k) => !raios.arquivos.has(k));
    if (novas.length) $("raios-status").textContent = `Baixando os raios do satélite… (${novas.length} arquivos)`;
    // baixa de 6 em 6 para não travar a conexão
    for (let i = 0; i < novas.length; i += 6) {
      const lote = await Promise.allSettled(novas.slice(i, i + 6).map(baixarArquivoGLM));
      lote.forEach((x, j) => { if (x.status === "fulfilled") raios.arquivos.set(novas[i + j], x.value); });
      if (!raios.ligado) return;
    }
    desenharRaios();
  } catch {
    $("raios-status").textContent = "Não consegui baixar os raios agora. Tento de novo em 2 minutos.";
  } finally { raios.carregando = false; }
}

const distanciaKm = (a, b) => {
  const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
function desenharRaios() {
  if (!raios.ligado || !radar.mapa) return;
  raios.pintor ||= L.canvas({ padding: 0.3 });
  raios.grupo?.remove();
  raios.grupo = L.layerGroup().addTo(radar.mapa);
  const area = radar.mapa.getBounds().pad(0.3), agora = Date.now(), cidadeP = radar.marcador?.getLatLng();
  let noMapa = 0, perto = 0, maisPerto = Infinity;
  for (const { t, pts } of raios.arquivos.values()) {
    const idade = (agora - t) / 60000;
    const cor = idade < 2 ? "#ffffff" : idade < 5 ? "#ffe45c" : "#ffa24c";
    for (const p of pts) {
      if (cidadeP) {
        const km = distanciaKm([cidadeP.lat, cidadeP.lng], p);
        if (km < 30) perto++;
        maisPerto = Math.min(maisPerto, km);
      }
      if (!area.contains(p)) continue;
      noMapa++;
      L.circleMarker(p, { renderer: raios.pintor, radius: idade < 2 ? 4 : 3, stroke: true, weight: 1, color: "rgba(0,0,0,.6)",
        fillColor: cor, fillOpacity: 0.95, interactive: false, pane: "rotulos" }).addTo(raios.grupo);
    }
  }
  const hora = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  const pertoTxt = !cidadeP ? "" : perto ? ` · <strong>${perto} a menos de 30 km da cidade</strong>`
    : maisPerto < 300 ? ` · o mais perto a ${Math.round(maisPerto)} km da cidade` : " · nenhum perto da cidade";
  $("raios-status").innerHTML = `<b class="raio-ico" aria-hidden="true">⚡</b>${noMapa} raios no mapa nos últimos 10 min${pertoTxt} · ${hora} · <a href="https://www.goes-r.gov/spacesegment/glm.html" target="_blank" rel="noopener">satélite GOES-19 (NOAA)</a>`;
}

function ligarRaios(ligar) {
  raios.ligado = ligar;
  $("radar-raios").setAttribute("aria-pressed", String(ligar));
  $("raios-status").hidden = !ligar;
  clearInterval(raios.timer);
  if (!ligar) { raios.grupo?.remove(); raios.grupo = null; return; }
  $("raios-status").textContent = "Buscando os raios do satélite…";
  atualizarRaios();
  raios.timer = setInterval(atualizarRaios, 2 * 60000);
}

function ligarCamadas() {
  document.querySelectorAll(".radar-camadas [data-camada]").forEach((b) => b.addEventListener("click", () => escolherCamada(b.dataset.camada)));
  $("radar-raios").addEventListener("click", () => ligarRaios(!raios.ligado));
  window.addEventListener("hashchange", () => { if (location.hash !== "#radar" && raios.ligado) ligarRaios(false); });
  // o mapa é criado depois; liga os eventos quando ele existir
  const espera = setInterval(() => {
    if (!radar.mapa) return;
    clearInterval(espera);
    radar.mapa.on("moveend", () => { conferirAreaDoCampo(); if (raios.ligado) desenharRaios(); });
  }, 500);
}
ligarCamadas();
