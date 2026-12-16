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
  for (const q of radar.quadros) q.camada?.remove();
  radar.quadros = [];

  const [radarRes, prevRes] = await Promise.allSettled([
    fetch(RAINVIEWER, { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
    previsaoEmGrade(centro[0], centro[1]),
  ]);

  if (radarRes.status === "fulfilled") {
    const j = radarRes.value;
    for (const f of j.radar?.past || []) {
      const camada = L.tileLayer(`${j.host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`, {
        opacity: 0, maxNativeZoom: RADAR_ZOOM_MAX, maxZoom: 10, zIndex: 10,
        attribution: '<a href="https://www.rainviewer.com/" target="_blank" rel="noopener">RainViewer</a>',
      }).addTo(radar.mapa);   // todos entram no mapa invisíveis: as imagens já ficam baixadas para a animação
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
  q.forEach((x, k) => x.camada.setOpacity(k === i ? (x.tipo === "radar" ? 0.85 : 0.8) : 0));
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
