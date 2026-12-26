"use strict";

const VERSAO = "0.14.2";
const INMET = "https://apiprevmet3.inmet.gov.br";
const NOMINATIM = "https://nominatim.openstreetmap.org/reverse";
const NOMINATIM_BUSCA = "https://nominatim.openstreetmap.org/search";
// Toda a previsão vem do Open-Meteo (v0.14.0). Do INMET ficam os avisos oficiais.
const OPEN_METEO = "https://api.open-meteo.com/v1/forecast";
const GEOCODIFICAR = "https://geocoding-api.open-meteo.com/v1/search";
const CHAVE_COORD = "pdt:coord:"; // + código IBGE
const ESTADOS = { AC: "Acre", AL: "Alagoas", AP: "Amapá", AM: "Amazonas", BA: "Bahia", CE: "Ceará", DF: "Distrito Federal",
  ES: "Espírito Santo", GO: "Goiás", MA: "Maranhão", MT: "Mato Grosso", MS: "Mato Grosso do Sul", MG: "Minas Gerais",
  PA: "Pará", PB: "Paraíba", PR: "Paraná", PE: "Pernambuco", PI: "Piauí", RJ: "Rio de Janeiro", RN: "Rio Grande do Norte",
  RS: "Rio Grande do Sul", RO: "Rondônia", RR: "Roraima", SC: "Santa Catarina", SP: "São Paulo", SE: "Sergipe", TO: "Tocantins" };
const CHAVE_CIDADE = "pdt:cidade";
const CHAVE_FAVORITAS = "pdt:favoritas";
const CHAVE_CACHE = "pdt:cache2:"; // + código IBGE (cache2: previsão do Open-Meteo, v0.14.0)

const $ = (id) => document.getElementById(id);
let municipios = [];          // [[id, nome, uf], ...]
let cidade = null;            // {id, nome, uf}

// ---------- utilidades ----------
const semAcento = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ler = (k, padrao) => { try { return JSON.parse(localStorage.getItem(k)) ?? padrao; } catch { return padrao; } };
const gravar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* cota cheia: ignora */ } };

function status(msg, erro = false) {
  const el = $("status");
  el.textContent = msg || "";
  el.classList.toggle("erro", erro);
}

// Dados salvos no formato antigo (previsão do INMET, até a 0.13.0) não servem mais.
try { for (const k of Object.keys(localStorage)) if (/^pdt:(cache|mini):/.test(k)) localStorage.removeItem(k); } catch { /* sem armazenamento */ }

// "15/12/2026" -> Date
function dataBR(s) { const [d, m, a] = s.split("/").map(Number); return new Date(a, m - 1, d); }
// "2026-12-15 08:50" -> "15/12 08:50"
function quando(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2})/.exec(s || "");
  return m ? `${m[3]}/${m[2]} ${m[4]}` : esc(s);
}

// "2026-12-15 23:59" (horário de Brasília) já passou?
function fimPassou(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(s || "");
  if (!m) return false;
  const fim = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + 3, +m[5]); // UTC-3
  return fim < Date.now();
}

// ---------- dados ----------
async function baixarJSON(url, prazo = 20000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), prazo);   // servidor travado não pode segurar a tela
  try {
    return await lerJSON(await fetch(url, { cache: "no-store", signal: c.signal }));
  } finally { clearTimeout(t); }
}
function lerJSON(r) {
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// Mostra os últimos avisos salvos enquanto o INMET responde; depois troca pelos novos.
let rodadaAvisos = 0;
async function carregarAvisos(c, pedido, salvos) {
  const rodada = ++rodadaAvisos;
  const atual = () => rodada === rodadaAvisos && cidade?.id === c.id;
  renderizarAvisos(salvos, "consultando");
  try {
    const lista = avisosDaCidade(await pedido, c.id);
    if (!atual()) return;
    renderizarAvisos(lista);
    const cache = ler(CHAVE_CACHE + c.id, null);
    if (cache) gravar(CHAVE_CACHE + c.id, { ...cache, avisos: lista });
    const curtos = lista.map(({ descricao, severidade, nivel, cor, inicio, fim }) => ({ descricao, severidade, nivel, cor, inicio, fim }));
    try { window.Android?.atualizarAvisosWidget?.(JSON.stringify(curtos)); } catch { /* APK antigo */ }
  } catch { if (atual()) renderizarAvisos(salvos, "falhou"); }
}

async function carregarMunicipios() {
  municipios = await baixarJSON("data/municipios.json");
}

async function carregar(c) {
  cidade = c;
  gravar(CHAVE_CIDADE, c);
  $("nome-cidade").innerHTML = `${esc(c.nome)} <small>${esc(c.uf)}</small>`;
  atualizarFavoritas();
  status("Atualizando…");

  // Os avisos vêm do INMET, que às vezes demora ou trava: correm à parte e não seguram a previsão.
  const pedidoAvisos = baixarJSON(`${INMET}/avisos/ativos`, 60000);
  pedidoAvisos.catch(() => {});
  const [prev, chuva, quinze] = await Promise.allSettled([previsaoDaCidade(c), chuvaPorHora(c), quinzeDias(c)]);
  if (cidade?.id !== c.id) return;                     // trocou de cidade enquanto baixava

  const cache = ler(CHAVE_CACHE + c.id, null);
  const dados = {
    previsao: prev.status === "fulfilled" ? prev.value : cache?.previsao,
    avisos: cache?.avisos?.filter((a) => !fimPassou(a.fim)),
    chuva: chuva.status === "fulfilled" ? chuva.value : cache?.chuva,
    quinze: quinze.status === "fulfilled" ? quinze.value : cache?.quinze,
    quando: prev.status === "fulfilled" ? Date.now() : cache?.quando,
  };
  const falhou = prev.status === "rejected";
  if (dados.previsao) gravar(CHAVE_CACHE + c.id, dados);
  carregarAvisos(c, pedidoAvisos, dados.avisos);
  // Widget: do APK 1.5.0 em diante ele mesmo busca no Open-Meteo e só precisa da cidade. Os anteriores usam a previsão do INMET.
  if (window.Android?.atualizarWidgetCidade) {
    coordenadas(c).then(({ lat, lon }) => { if (cidade?.id === c.id) window.Android.atualizarWidgetCidade(JSON.stringify(c), lat, lon); }).catch(() => {});
  } else if (window.Android?.atualizarWidget) {
    baixarJSON(`${INMET}/previsao/${c.id}`, 30000)
      .then((j) => { if (j[c.id] && cidade?.id === c.id) window.Android.atualizarWidget(JSON.stringify(c), JSON.stringify(j[c.id])); }).catch(() => {});
  }

  if (!dados.previsao) {
    status("Não consegui baixar a previsão, e não há dados salvos para esta cidade.", true);
    $("agora").innerHTML = $("temperatura").innerHTML = $("aneis").innerHTML = $("detalhes").innerHTML = $("hoje").innerHTML = $("chuva").innerHTML = $("quinze").innerHTML = "";
    if (typeof limparExtras === "function") limparExtras();
    return;
  }
  renderizarTemperatura(dados.chuva);
  renderizarPrevisao(dados.previsao, dados.chuva);
  renderizarChuva(dados.chuva);
  renderizarQuinze(dados.quinze);
  $("atualizado").textContent = dados.quando ? `atualizado ${new Date(dados.quando).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}` : "";
  status(falhou ? "Sem conexão: mostrando os últimos dados salvos." : "", falhou);
  if (typeof carregarExtras === "function") carregarExtras(c, dados);   // extras.js (v0.10.0)
}

// Junta "hoje" e "futuro", remove repetidos e mantém só os que atingem o município.
function avisosDaCidade(json, id) {
  const vistos = new Set();
  const lista = [];
  for (const a of [...(json.hoje || []), ...(json.futuro || [])]) {
    if (vistos.has(a.codigo)) continue;
    vistos.add(a.codigo);
    const geos = String(a.geocodes || "").split(",").map((g) => g.trim());
    if (!geos.includes(String(id))) continue;
    if (fimPassou(a.fim)) continue;
    lista.push({
      codigo: a.codigo, descricao: a.descricao, severidade: a.severidade,
      nivel: a.id_severidade, cor: a.aviso_cor, icone: a.icone,
      inicio: a.inicio, fim: a.fim, riscos: a.riscos, instrucoes: a.instrucoes,
    });
  }
  return lista.sort((x, y) => (x.inicio > y.inicio ? 1 : -1));
}

// Coordenadas do município (Open-Meteo pelo nome + estado), guardadas para não repetir.
async function coordenadas(c) {
  const salva = ler(CHAVE_COORD + c.id, null);
  if (salva) return salva;
  const url = `${GEOCODIFICAR}?name=${encodeURIComponent(c.nome)}&count=20&language=pt&countryCode=BR`;
  const r = await baixarJSON(url);
  const estado = semAcento(ESTADOS[c.uf] || "");
  const doEstado = (r.results || []).filter((x) => semAcento(x.admin1 || "") === estado);
  const letras = (s) => semAcento(s).replace(/[^a-z]/g, "");      // "Ji-Paraná" = "Ji Paraná", "d'Água" = "d’Água"
  // Prefere a sede do município (PPLA/PPLA2/PPLC) a bairros ou povoados de mesmo nome.
  const sede = (x) => /^PPL(C|A\d?)$/.test(x.feature_code || "") ? 0 : 1;
  let achado = doEstado.filter((x) => letras(x.name) === letras(c.nome)).sort((a, b) => sede(a) - sede(b))[0];
  if (!achado) {                                                  // cerca de 2% dos municípios só aparecem no OpenStreetMap
    const q = new URLSearchParams({ format: "jsonv2", city: c.nome, state: ESTADOS[c.uf] || c.uf, countrycodes: "br", limit: "1" });
    const o = (await baixarJSON(`${NOMINATIM_BUSCA}?${q}`))[0];
    if (o) achado = { latitude: Number(o.lat), longitude: Number(o.lon) };
  }
  if (!achado) throw new Error("município sem coordenadas");
  const coord = { lat: achado.latitude, lon: achado.longitude };
  gravar(CHAVE_COORD + c.id, coord);
  return coord;
}

// 24 valores de chuva (mm na hora que termina em cada horário) e chance de chuva, para hoje.
async function chuvaPorHora(c) {
  const { lat, lon } = await coordenadas(c);
  const url = `${OPEN_METEO}?latitude=${lat}&longitude=${lon}&hourly=precipitation,precipitation_probability,temperature_2m,apparent_temperature,wind_speed_10m,wind_gusts_10m,wind_direction_10m,uv_index&timezone=America%2FSao_Paulo&forecast_days=1`;
  const r = await baixarJSON(url);
  const h = r.hourly || {};
  return {
    dia: (h.time?.[0] || "").slice(0, 10),
    mm: (h.precipitation || []).map((v) => v ?? 0),
    chance: (h.precipitation_probability || []).map((v) => v ?? null),
    temp: (h.temperature_2m || []).filter((v) => v != null),
    // v0.10.0: vento, sensação térmica e índice UV (card "Vento e sensação" e "UV e qualidade do ar")
    sensacao: h.apparent_temperature || [], vento: h.wind_speed_10m || [], rajada: h.wind_gusts_10m || [],
    direcao: h.wind_direction_10m || [], uv: h.uv_index || [],
  };
}

// Previsão de hoje e amanhã (Open-Meteo, v0.14.0), por data "dd/mm/aaaa", com manhã, tarde e noite.
// Guarda também as horas e o tempo de agora segundo o modelo, para a tela principal.
async function previsaoDaCidade(c) {
  const { lat, lon } = await coordenadas(c);
  const j = await baixarJSON(`${OPEN_METEO}?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,is_day` +
    "&hourly=temperature_2m,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min,relative_humidity_2m_max,relative_humidity_2m_min," +
    "wind_speed_10m_max,wind_direction_10m_dominant,sunrise,sunset&timezone=America%2FSao_Paulo&forecast_days=2");
  const d = j.daily || {}, h = j.hourly || {}, saida = {};
  (d.time || []).forEach((iso, i) => {
    if (d.temperature_2m_max?.[i] == null || d.temperature_2m_min?.[i] == null) return;
    const [a, m, dd] = iso.split("-");
    const horas = (h.time || []).map((t, k) => ({
      dia: t.slice(0, 10), hora: Number(t.slice(11, 13)), temp: h.temperature_2m?.[k], codigo: h.weather_code?.[k], sol: h.is_day?.[k] === 1,
    })).filter((x) => x.dia === iso && x.temp != null).map(({ dia, ...x }) => x);
    const hhmm = (t) => (t || "").slice(11, 16).replace(":", "h");
    saida[`${dd}/${m}/${a}`] = {
      base: {
        dia_semana: new Date(+a, m - 1, +dd).toLocaleDateString("pt-BR", { weekday: "long" }).replace(/^./, (x) => x.toUpperCase()),
        nascer: hhmm(d.sunrise?.[i]), ocaso: hhmm(d.sunset?.[i]),
        umidade_max: d.relative_humidity_2m_max?.[i] ?? null, umidade_min: d.relative_humidity_2m_min?.[i] ?? null,
        vento: d.wind_speed_10m_max?.[i] ?? null, direcao: d.wind_direction_10m_dominant?.[i] ?? null,
      },
      max: Math.round(d.temperature_2m_max[i]), min: Math.round(d.temperature_2m_min[i]), horas,
      manha: periodoDasHoras(horas, 6, 11), tarde: periodoDasHoras(horas, 12, 17), noite: periodoDasHoras(horas, 18, 23),
    };
  });
  const primeiro = Object.values(saida)[0];
  if (!primeiro) throw new Error("previsão vazia");
  if (j.current?.temperature_2m != null) primeiro.agora = {
    em: Date.now(), temp: j.current.temperature_2m, codigo: j.current.weather_code, sol: j.current.is_day === 1,
  };
  return saida;
}

// Resume um período: se chove em alguma hora, vale a chuva mais forte; se não, o céu mais frequente.
function periodoDasHoras(horas, de, ate) {
  const p = horas.filter((x) => x.hora >= de && x.hora <= ate);
  if (!p.length) return null;
  const molhadas = p.filter((x) => x.codigo >= 51);
  const vezes = (c) => p.filter((x) => x.codigo === c).length;
  const codigo = molhadas.length ? Math.max(...molhadas.map((x) => x.codigo))
    : p.map((x) => x.codigo).sort((a, b) => vezes(b) - vezes(a) || b - a)[0];
  const temps = p.map((x) => x.temp);
  return { max: Math.round(Math.max(...temps)), min: Math.round(Math.min(...temps)), codigo, sol: de < 18 };
}

// O dia a mostrar: hoje, se estiver nos dados salvos; "atual" é o tempo de agora (ou o da hora, se os dados forem de mais de 45 min).
function diaDaPrevisao(prev) {
  if (!prev) return null;
  const datas = Object.keys(prev).sort((a, b) => dataBR(a) - dataBR(b));
  const [a, m, dd] = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }).split("-");
  const data = prev[`${dd}/${m}/${a}`] ? `${dd}/${m}/${a}` : datas[0];
  const dia = prev[data];
  if (!dia) return null;
  const agora = dia.agora && Date.now() - dia.agora.em < 45 * 60000 ? dia.agora : dia.horas.find((x) => x.hora === agoraBR().h) || dia.agora || dia.horas[0];
  const [resumo, ic] = tempoOMM(agora.codigo, agora.sol);
  return { ...dia, data, atual: { temp: Math.round(agora.temp), codigo: agora.codigo, sol: agora.sol, resumo, ic } };
}

// Previsão diária de 15 dias (Open-Meteo, aprovada pelo usuário).
async function quinzeDias(c) {
  const { lat, lon } = await coordenadas(c);
  const url = `${OPEN_METEO}?latitude=${lat}&longitude=${lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max&timezone=America%2FSao_Paulo&forecast_days=15`;
  const d = (await baixarJSON(url)).daily || {};
  return (d.time || []).map((data, i) => ({
    data, codigo: d.weather_code?.[i], max: d.temperature_2m_max?.[i], min: d.temperature_2m_min?.[i],
    mm: d.precipitation_sum?.[i] ?? 0, chance: d.precipitation_probability_max?.[i] ?? null,
  })).filter((x) => x.max != null && x.min != null);
}

const mmBR = (v) => v.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// Ícones de linha (24x24, traço na cor do texto).
const ICONES = {
  gota: '<path d="M12 3s6 6.6 6 11a6 6 0 0 1-12 0c0-4.4 6-11 6-11z"/>',
  vento: '<path d="M3 8h11a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h8"/>',
  nascer: '<path d="M3 18h18M7 18a5 5 0 0 1 10 0M12 4v5M9.5 6.5 12 4l2.5 2.5M5 11l1.4 1.4M19 11l-1.4 1.4"/>',
  ocaso: '<path d="M3 18h18M7 18a5 5 0 0 1 10 0M12 4v5M9.5 6.5 12 9l2.5-2.5M5 11l1.4 1.4M19 11l-1.4 1.4"/>',
  chuva: '<path d="M7 15a4 4 0 0 1 .5-8A5.5 5.5 0 0 1 18 8.5a3.5 3.5 0 0 1-1 6.5H7z"/><path d="M8 19l-1 2M12 19l-1 2M16 19l-1 2"/>',
  guarda: '<path d="M3 12a9 9 0 0 1 18 0H3zM12 12v6a2 2 0 0 0 4 0M12 3v0"/>',
  alerta: '<path d="M12 3 2 20h20L12 3zM12 10v4M12 17h.01"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  seta: '<path d="M6 9l6 6 6-6"/>',
};
const icone = (n, cls = "ico") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONES[n]}</svg>`;

// Hora e data em Brasília (os avisos e o gráfico usam esse fuso).
function agoraBR() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    weekday: "long", day: "numeric", month: "long",
  }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { h: Number(p.hour), m: Number(p.minute), hora: `${p.hour}:${p.minute}`, data: `${p.weekday}, ${p.day} de ${p.month}` };
}
const periodoAtual = (h) => (h < 12 ? "manha" : h < 18 ? "tarde" : "noite");
const NOMES_PERIODO = { manha: "Manhã", tarde: "Tarde", noite: "Noite" };
const ABREV = (s) => (s || "").split("-")[0].slice(0, 3);

// ---------- plano de fundo que segue a previsão ----------
// Cada código de tempo (OMM) cai em um cenário. Situações muito parecidas dividem a imagem:
// trovoada usa tempestade; garoa e chuva comum usam chuvoso; pancadas e chuva forte usam chuva-forte.
function cenario(codigo, temp) {
  if (codigo === 96 || codigo === 99) return "granizo";
  if (codigo === 95) return "tempestade";
  if ((codigo >= 71 && codigo <= 77) || codigo === 85 || codigo === 86) return "neve";
  if ([65, 67, 81, 82].includes(codigo)) return "chuva-forte";
  if (codigo >= 51) return "chuvoso";
  if (codigo === 48 || (codigo <= 2 && temp <= 3)) return "geada";   // céu aberto e até 3°: condição típica de geada
  if (codigo === 45) return "neblina";
  return codigo === 3 ? "nublado" : codigo === 2 ? "parcial" : codigo <= 1 ? "ensolarado" : "parcial";
}
// Noite = antes do nascer ou depois do pôr do sol de hoje ("05h15" / "18h50").
function ehNoite(a, nascer, ocaso) {
  const min = (s) => { const m = /(\d{1,2})h(\d{2})/.exec(s || ""); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const agora = a.h * 60 + a.m, n = min(nascer) ?? 6 * 60, o = min(ocaso) ?? 18 * 60;
  return agora < n || agora >= o;
}
let fundoAtual = "";
function aplicarFundo(nome, noite) {
  const arquivo = `fundos/${noite ? "noite" : "dia"}-${nome}.webp`;
  document.body.dataset.ceu = noite ? "noite" : "dia";
  if (arquivo === fundoAtual) return;
  fundoAtual = arquivo;
  const img = new Image();
  img.onload = () => {
    if (fundoAtual !== arquivo) return;
    const camadas = document.querySelectorAll("#fundo .camada");
    const [ativa, livre] = camadas[0].classList.contains("visivel") ? camadas : [camadas[1], camadas[0]];
    livre.style.backgroundImage = `url("${arquivo}")`;
    livre.classList.add("visivel");
    ativa.classList.remove("visivel");
  };
  img.src = arquivo;
}

// ---------- temperatura hoje: curva brilhante hora a hora (Open-Meteo) ----------
function renderizarTemperatura(ch) {
  const el = $("temperatura");
  const temps = ch?.temp?.length ? ch.temp : null;
  if (!temps) { el.innerHTML = ""; return; }
  const a = agoraBR();
  const L = 340, A = 110;
  const mn = Math.min(...temps), mx = Math.max(...temps), faixa = Math.max(1, mx - mn);
  const px = (i) => 10 + (i / (temps.length - 1)) * (L - 20);
  const py = (t) => 22 + (1 - (t - mn) / faixa) * (A - 44);
  const pts = temps.map((t, i) => [px(i), py(t)]);
  const curva = pts.reduce((d, [x, y], i) => {
    if (!i) return `M${x.toFixed(1)},${y.toFixed(1)}`;
    const [x0, y0] = pts[i - 1], cx = (x0 + x) / 2;
    return `${d} C${cx.toFixed(1)},${y0.toFixed(1)} ${cx.toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`;
  }, "");
  const agoraI = ch.dia === new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" })
    ? Math.min(temps.length - 1, a.h) : -1;
  const pontos = pts.map(([x, y], i) => (i % 3 === 0 || i === agoraI)
    ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${i === agoraI ? 4.5 : 2.6}" class="${i === agoraI ? "ponto-agora" : "ponto"}"/>` : "").join("");
  const rotulo = agoraI >= 0
    ? `<text class="rotulo-agora" x="${Math.min(L - 34, pts[agoraI][0] + 8)}" y="${Math.max(12, pts[agoraI][1] - 9)}">agora ${Math.round(temps[agoraI])}°</text>` : "";
  const horas = [0, 6, 12, 18].map((hh) => `<text class="eixo-onda" x="${px(hh)}" y="${A - 2}" text-anchor="middle">${hh}h</text>`).join("");

  el.innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Temperatura hoje</span>
        <span class="sutil">${Math.round(mn)}° a <strong>${Math.round(mx)}°</strong></span></div>
      <svg class="onda" viewBox="0 0 ${L} ${A}" role="img"
        aria-label="Temperatura ao longo do dia: de ${Math.round(mn)}° a ${Math.round(mx)}°">
        <defs>
          <linearGradient id="grad-onda" x1="0" x2="1"><stop offset="0" style="stop-color:var(--quente)" stop-opacity=".3"/><stop offset=".5" style="stop-color:var(--quente)"/><stop offset="1" style="stop-color:var(--quente-claro)"/></linearGradient>
          <linearGradient id="grad-onda-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--quente)" stop-opacity=".22"/><stop offset="1" style="stop-color:var(--quente)" stop-opacity="0"/></linearGradient>
        </defs>
        <path class="onda-area" d="${curva} L${px(temps.length - 1)},${A - 14} L${px(0)},${A - 14} Z"/>
        <path class="onda-linha" d="${curva}"/>
        ${pontos}${rotulo}${horas}
      </svg>
      <div class="fonte">temperatura hora a hora · modelo numérico via Open-Meteo</div>
    </div>`;
}

// ---------- avisos (lista no estilo de tarefas) ----------
function renderizarAvisos(avisos, estado = "ok") {
  const el = $("avisos");
  const lista = avisos || [];
  // Sem resposta do INMET não dá para afirmar que está tranquilo.
  const semConsulta = estado !== "ok", esperando = estado === "consultando";
  const falha = `<div class="linha-aviso calma"><span class="marca">${icone("alerta")}</span>
      <div class="linha-texto">${esperando ? "Consultando os avisos…" : "Não consegui consultar os avisos agora"}<small>${lista.length ? "mostrando os últimos recebidos" : esperando ? "aguardando a resposta do INMET" : "o INMET não respondeu; puxe a tela para tentar de novo"}</small></div></div>`;
  const corpo = semConsulta && !lista.length ? falha : (semConsulta ? falha : "") + (!lista.length
    ? `<div class="linha-aviso calma">
         <span class="marca ok">${icone("check")}</span>
         <div class="linha-texto">Nenhum aviso ativo</div>
         <span class="estado" style="color:var(--verde)">Tranquilo</span>
       </div>`
    : lista.map((a) => {
      const instr = String(a.instrucoes || "").split(",").map((s) => s.trim()).filter(Boolean);
      return `
      <details class="linha-aviso" style="--cor:${esc(a.cor)}">
        <summary>
          <span class="marca" aria-hidden="true"></span>
          <div class="linha-texto">${esc(a.descricao)}<small>${quando(a.inicio)} até ${quando(a.fim)}</small></div>
          <span class="estado">${esc(a.severidade)}</span>
        </summary>
        <div class="corpo">
          <strong>Riscos:</strong> ${esc(a.riscos)}
          ${instr.length ? `<br><strong>O que fazer:</strong><ul>${instr.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}
        </div>
      </details>`;
    }).join(""));
  el.innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Avisos do INMET</span>
        ${lista.length ? `<span class="contador">${lista.length}</span>` : ""}</div>
      ${corpo}
    </div>`;
}

// ---------- agora (solto, sem cartão), ao longo do dia, anéis e detalhes ----------
function renderizarPrevisao(prev, ch) {
  const d = diaDaPrevisao(prev), { base, atual, max, min, data } = d;
  const a = agoraBR();
  const periodos = ["manha", "tarde", "noite"].filter((p) => d[p]);

  const chances = (ch?.chance || []).filter((v) => v != null);
  const chance = chances.length ? Math.max(...chances) : null;
  const total = ch?.mm?.length ? ch.mm.reduce((x, y) => x + y, 0) : null;
  const umidade = base.umidade_max;
  aplicarFundo(cenario(atual.codigo, atual.temp), ehNoite(a, base.nascer, base.ocaso));

  $("dia-sub").textContent = `${data.slice(0, 5)} · ${(base.dia_semana || "").split("-")[0]} · ${cidade?.nome || ""}`;
  $("agora").innerHTML = `
    <a class="agora-solto agora-link" href="#dia" aria-label="Abrir os detalhes de hoje">
      <div class="agora-data">${esc(data.slice(0, 5))} · ${esc((base.dia_semana || "Hoje").split("-")[0])}
        <span class="agora-periodo">Agora</span></div>
      <div class="agora-meio">
        ${svgCeu(atual.ic, atual.sol)}
        <div class="agora-temp">${atual.temp}°</div>
      </div>
      <div class="agora-resumo">${esc(atual.resumo)}</div>
      <div class="agora-mm"><span>Máx <strong>${max}°</strong></span><span>Mín <strong>${min}°</strong></span></div>
      <span class="agora-mais">Detalhes de hoje <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></span>
    </a>`;

  $("hoje").innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Ao longo do dia</span></div>
      ${periodos.length ? `<div class="periodos">${periodos.map((p) => {
        const x = d[p], [desc, ic] = tempoOMM(x.codigo, x.sol);
        return `<div class="periodo${p === periodoAtual(a.h) ? " atual" : ""}">
          <div class="nome">${NOMES_PERIODO[p]}</div>
          ${svgCeu(ic, x.sol)}
          <div class="temp">${x.max}° <span>${x.min}°</span></div>
          <div class="resumo">${esc(desc)}</div>
        </div>`;
      }).join("")}</div>` : `<div>${esc(atual.resumo)}</div>`}
    </div>`;

  const anel = (titulo, valor, rotulo, classe) => `
    <div class="cartao anel-cartao">
      <div class="titulo-cartao">${titulo}</div>
      <div class="anel-caixa" role="img" aria-label="${titulo}: ${valor ?? "sem dado"}%">
        <div class="anel ${classe}" style="--p:${valor ?? 0}"></div>
        <div class="anel-miolo"><strong>${valor == null ? "–" : valor + "%"}</strong><small>${rotulo}</small></div>
      </div>
    </div>`;
  $("aneis").innerHTML = `<div class="dupla">
    ${anel("Chance de chuva", chance, "máxima hoje", "")}
    ${anel("Umidade", umidade, `máxima · mín ${base.umidade_min ?? "–"}%`, "anel-quente")}
  </div>`;

  const blocos = [
    ["vento", base.vento == null ? "–" : `até ${Math.round(base.vento)} km/h`, base.direcao == null ? "Vento" : `Vento ${RUMOS[rumo(base.direcao)]}`],
    ["chuva", total == null ? "–" : `${mmBR(total)} mm`, "Chuva hoje"],
  ];
  $("detalhes").innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Detalhes de hoje</span></div>
      <div class="blocos" style="--colunas:${blocos.length}">${blocos.map(([ic, valor, nome]) => `
        <div class="bloco"><span class="bloco-ico">${icone(ic)}</span><strong>${valor}</strong><small>${nome}</small></div>`).join("")}
      </div>
    </div>`;

}

// ---------- próximos 15 dias (Open-Meteo) ----------
// Códigos de tempo da OMM (WMO) -> descrição e ícone de linha no estilo do app.
const TEMPO_OMM = {
  0: ["Céu limpo", "sol"], 1: ["Predomínio de sol", "sol"], 2: ["Parcialmente nublado", "solNuvem"], 3: ["Nublado", "nuvem"],
  45: ["Nevoeiro", "neblina"], 48: ["Nevoeiro com geada", "neblina"],
  51: ["Garoa fraca", "garoa"], 53: ["Garoa", "garoa"], 55: ["Garoa forte", "garoa"], 56: ["Garoa congelante", "garoa"], 57: ["Garoa congelante", "garoa"],
  61: ["Chuva fraca", "chuva"], 63: ["Chuva", "chuva"], 65: ["Chuva forte", "chuva"], 66: ["Chuva congelante", "chuva"], 67: ["Chuva congelante", "chuva"],
  71: ["Neve fraca", "neve"], 73: ["Neve", "neve"], 75: ["Neve forte", "neve"], 77: ["Grãos de neve", "neve"], 85: ["Pancadas de neve", "neve"], 86: ["Pancadas de neve", "neve"],
  80: ["Pancadas de chuva fracas", "pancadas"], 81: ["Pancadas de chuva", "pancadas"], 82: ["Pancadas de chuva fortes", "chuva"],
  95: ["Trovoadas", "trovoada"], 96: ["Trovoadas com granizo", "trovoada"], 99: ["Trovoadas com granizo", "trovoada"],
};
const NUVEM = (y = 0) => `<path class="t-nuvem" transform="translate(0 ${y})" d="M7.5 15h9.5a3.5 3.5 0 0 0 .4-7 5.5 5.5 0 0 0-10.7 1.4A2.8 2.8 0 0 0 7.5 15z"/>`;
const SOL_PEQ = '<g class="t-sol"><circle cx="8" cy="8" r="2.6"/><path d="M8 2.6v1.2M3.2 8H2.6M4.2 4.2l.8.8M11.8 4.2l-.8.8"/></g>';
const DESENHO_TEMPO = {
  sol: '<g class="t-sol"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/></g>',
  solNuvem: SOL_PEQ + NUVEM(4),
  nuvem: NUVEM(2),
  neblina: '<path class="t-nuvem" d="M4 9h16M6 13h12M4 17h16"/>',
  garoa: NUVEM(0) + '<path class="t-gota" d="M9 18.5v.1M12 20v.1M15 18.5v.1"/>',
  chuva: NUVEM(0) + '<path class="t-gota" d="M9 18l-1 3M12.5 18l-1 3M16 18l-1 3"/>',
  pancadas: SOL_PEQ + NUVEM(1) + '<path class="t-gota" d="M10.5 19l-1 2.5M14 19l-1 2.5"/>',
  trovoada: NUVEM(0) + '<path class="t-raio" d="M12.5 16 10.5 19.5h3L11.5 23"/>',
  neve: NUVEM(0) + '<path class="t-gota" d="M9 19.5h.1M12 21h.1M15 19.5h.1M10.5 22h.1M13.5 22h.1"/>',
};
// De noite não se fala em sol: "Predomínio de sol" vira "Poucas nuvens".
const tempoOMM = (c, sol = true) => (!sol && c === 1 ? ["Poucas nuvens", "sol"] : TEMPO_OMM[c] || ["Sem descrição", "nuvem"]);
// Cor da temperatura (frio azul -> quente laranja), para as barras de mínima a máxima.
const CORES_TEMP = [[5, [77, 159, 239]], [15, [99, 196, 196]], [22, [166, 214, 114]], [28, [255, 191, 105]], [34, [255, 122, 69]]];
function corTemp(t) {
  if (t <= CORES_TEMP[0][0]) return `rgb(${CORES_TEMP[0][1]})`;
  for (let i = 1; i < CORES_TEMP.length; i++) {
    const [t1, c1] = CORES_TEMP[i];
    if (t <= t1) {
      const [t0, c0] = CORES_TEMP[i - 1], f = (t - t0) / (t1 - t0);
      return `rgb(${c0.map((v, k) => Math.round(v + (c1[k] - v) * f))})`;
    }
  }
  return `rgb(${CORES_TEMP.at(-1)[1]})`;
}
const DIAS_SEMANA = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

function renderizarQuinze(dias) {
  const el = $("quinze");
  if (!dias?.length) { el.innerHTML = ""; return; }
  const gmax = Math.max(...dias.map((d) => d.max)), gmin = Math.min(...dias.map((d) => d.min));
  const faixa = Math.max(1, gmax - gmin);
  const r = Math.round;
  el.innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Próximos ${dias.length} dias</span><span class="sutil">mín · máx</span></div>
      <ul class="quinze" role="list">
        ${dias.map((d, i) => {
          const [desc, ic] = tempoOMM(d.codigo);
          const [a, m, dd] = d.data.split("-").map(Number);
          const nome = i === 0 ? "Hoje" : DIAS_SEMANA[new Date(a, m - 1, dd).getDay()];
          const esq = ((d.min - gmin) / faixa) * 100, larg = Math.max(4, ((d.max - d.min) / faixa) * 100);
          const chance = d.chance != null && d.chance >= 20 ? `<span class="q-chance">${icone("gota", "ico q-gota")}${d.chance}%</span>` : "";
          return `<li>
            <details class="q-dia">
              <summary aria-label="${nome} ${dd}/${m}: ${esc(desc)}, mínima ${r(d.min)}°, máxima ${r(d.max)}°${d.chance != null ? `, chance de chuva ${d.chance}%` : ""}">
                <span class="q-nome">${nome}<small>${String(dd).padStart(2, "0")}/${String(m).padStart(2, "0")}</small></span>
                <svg class="q-ico" viewBox="0 0 24 24" aria-hidden="true">${DESENHO_TEMPO[ic]}</svg>
                <span class="q-chance-caixa">${chance}</span>
                <span class="q-min">${r(d.min)}°</span>
                <span class="q-trilho"><span class="q-faixa" style="left:${esq}%;width:${larg}%;background:linear-gradient(90deg,${corTemp(d.min)},${corTemp(d.max)})"></span></span>
                <span class="q-max">${r(d.max)}°</span>
              </summary>
              <div class="q-detalhe">${esc(desc)} · chuva ${mmBR(d.mm)} mm${d.chance != null ? ` · chance ${d.chance}%` : ""}</div>
              <div class="q-horas" data-data="${d.data}" data-max="${d.max}" data-min="${d.min}"></div>
            </details>
          </li>`;
        }).join("")}
      </ul>
      <div class="fonte">toque num dia para ver a previsão hora a hora · via <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a></div>
    </div>`;
  el.querySelectorAll("details.q-dia").forEach((det) => det.addEventListener("toggle", () => { if (det.open) abrirHorasDoDia(det); }));
}

// ---------- hora a hora de um dia dos 15 (v0.13.0) ----------
// Ao abrir um dia: céu a cada 2 horas, linha da temperatura e barras de chuva por hora. Fonte: Open-Meteo.
// Um pedido só traz os 15 dias; abrir vários dias seguidos não repete a consulta (o Open-Meteo recusa o excesso com 429).
const horasGuardadas = new Map();   // código IBGE -> {em, promessa}
function horasDosDias(c) {
  const salvo = horasGuardadas.get(c.id);
  if (salvo && Date.now() - salvo.em < 30 * 60e3) return salvo.promessa;
  const promessa = (async () => {
    const { lat, lon } = await coordenadas(c);
    const url = `${OPEN_METEO}?latitude=${lat}&longitude=${lon}&hourly=weather_code,temperature_2m,precipitation,precipitation_probability,is_day&timezone=America%2FSao_Paulo&forecast_days=15`;
    const j = await baixarJSON(url).catch(async () => { await new Promise((r) => setTimeout(r, 1500)); return baixarJSON(url); });
    const h = j.hourly || {}, dias = {};
    (h.time || []).forEach((t, i) => {
      if (h.temperature_2m?.[i] == null) return;
      (dias[t.slice(0, 10)] ??= []).push({
        hora: Number(t.slice(11, 13)), codigo: h.weather_code?.[i], temp: h.temperature_2m[i],
        mm: h.precipitation?.[i] ?? 0, chance: h.precipitation_probability?.[i] ?? null, dia: h.is_day?.[i] === 1,
      });
    });
    return dias;
  })();
  horasGuardadas.set(c.id, { em: Date.now(), promessa });
  promessa.catch(() => { if (horasGuardadas.get(c.id)?.promessa === promessa) horasGuardadas.delete(c.id); });
  return promessa;
}
const horasDaData = async (c, data) => (await horasDosDias(c))[data] || [];

// À noite o sol vira lua.
const DESENHO_LUA = '<path class="t-lua" d="M14.5 4.5a7.5 7.5 0 1 0 5 12.6A6.2 6.2 0 0 1 14.5 4.5z"/>';
const DESENHO_LUA_PEQ = '<path class="t-lua" d="M8.4 2.8a3.8 3.8 0 1 0 3.2 5.6A3.1 3.1 0 0 1 8.4 2.8z"/>';
function desenhoCeu(ic, dia) {
  if (dia) return DESENHO_TEMPO[ic];
  if (ic === "sol") return DESENHO_LUA;
  if (ic === "solNuvem") return DESENHO_LUA_PEQ + NUVEM(4);
  if (ic === "pancadas") return DESENHO_TEMPO.pancadas.replace(SOL_PEQ, DESENHO_LUA_PEQ);
  return DESENHO_TEMPO[ic];
}

const svgCeu = (ic, dia, cls = "ceu") => `<svg class="q-ico ${cls}" viewBox="0 0 24 24" aria-hidden="true">${desenhoCeu(ic, dia)}</svg>`;

async function abrirHorasDoDia(det) {
  const caixa = det.querySelector(".q-horas");
  if (!caixa || caixa.dataset.pronto === cidade?.id) return;
  caixa.innerHTML = '<p class="q-horas-aviso">Carregando a previsão hora a hora…</p>';
  try {
    const horas = await horasDaData(cidade, caixa.dataset.data);
    if (horas.length < 24) throw new Error("dia incompleto");
    desenharHorasDoDia(caixa, horas, caixa.dataset.data, Number(caixa.dataset.max), Number(caixa.dataset.min));
    caixa.dataset.pronto = cidade.id;
  } catch {
    caixa.innerHTML = '<p class="q-horas-aviso">Não foi possível carregar a previsão hora a hora. Feche e abra o dia de novo para tentar outra vez.</p>';
  }
}

function desenharHorasDoDia(caixa, horas, data, maxDia, minDia) {
  const L = 320, A = 170, esq = 4, dir = 4, w = L - esq - dir;
  const x = (hh) => esq + ((hh + 0.5) / 24) * w;
  const r = Math.round;
  // Temperatura: faixa de 40 a 80 px.
  const temps = horas.map((h) => h.temp);
  // A máxima e a mínima do dia podem cair entre as horas: em dias distantes o modelo só calcula de 3 em 3 ou de 6 em 6 horas.
  const picoHoras = Math.max(...temps);
  const tmax = Math.max(maxDia, picoHoras), tmin = Math.min(minDia, ...temps), faixaT = Math.max(4, tmax - tmin);
  const tTopo = 44, tBase = 84;
  const yT = (t) => tBase - ((t - tmin) / faixaT) * (tBase - tTopo);
  const pts = horas.map((h) => [x(h.hora), yT(h.temp)]);
  const linha = pts.reduce((d, [px, py], i) => {
    if (!i) return `M${px.toFixed(1)},${py.toFixed(1)}`;
    const [x0, y0] = pts[i - 1], cx = (x0 + px) / 2;
    return `${d} C${cx.toFixed(1)},${y0.toFixed(1)} ${cx.toFixed(1)},${py.toFixed(1)} ${px.toFixed(1)},${py.toFixed(1)}`;
  }, "");
  // Chuva: barras por hora, de 96 a 128 px; escala mínima de 2 mm para garoa não parecer temporal.
  const cBase = 132, cAlt = 32;
  const picoMm = Math.max(...horas.map((h) => h.mm));
  const topoMm = Math.max(2, picoMm);
  const largBarra = w / 24 - 3;
  const barras = horas.filter((h) => h.mm >= 0.05).map((h) => {
    const alt = Math.max(2, (h.mm / topoMm) * cAlt);
    return `<rect class="qh-barra" x="${(x(h.hora) - largBarra / 2).toFixed(1)}" y="${(cBase - alt).toFixed(1)}" width="${largBarra.toFixed(1)}" height="${alt.toFixed(1)}" rx="2"/>`;
  }).join("");
  const totalMm = horas.reduce((a, h) => a + h.mm, 0);
  const semChuva = totalMm < 0.05 ? `<text class="eixo" x="${L / 2}" y="${cBase - 10}" text-anchor="middle">sem chuva prevista</text>` : "";
  // A cada 2 horas: ícone do céu (o tempo mais forte das duas horas), temperatura e hora.
  const colunas = [];
  for (let hh = 0; hh < 24; hh += 2) {
    const par = horas.filter((h) => h.hora === hh || h.hora === hh + 1);
    const pior = par.reduce((a, b) => ((b.codigo ?? 0) > (a.codigo ?? 0) ? b : a), par[0]);
    const [, ic] = tempoOMM(pior.codigo);
    const h0 = horas.find((h) => h.hora === hh);
    const chance = Math.max(...par.map((h) => h.chance ?? 0));
    colunas.push(`
      <svg class="q-ico" x="${(x(hh) - 11).toFixed(1)}" y="1" width="22" height="22" viewBox="0 0 24 24">${desenhoCeu(ic, pior.dia)}</svg>
      <text class="qh-temp" x="${x(hh).toFixed(1)}" y="${(yT(h0.temp) - 6).toFixed(1)}" text-anchor="middle">${r(h0.temp)}°</text>
      <circle class="qh-ponto" cx="${x(hh).toFixed(1)}" cy="${yT(h0.temp).toFixed(1)}" r="2.5"/>
      ${chance >= 20 ? `<text class="eixo" x="${x(hh).toFixed(1)}" y="${cBase + 12}" text-anchor="middle">${chance}%</text>` : ""}
      <text class="eixo" x="${x(hh).toFixed(1)}" y="${A - 4}" text-anchor="middle">${hh}h</text>`);
  }
  // Se a máxima ou a mínima da lista não aparece em nenhum rótulo, marca com uma linha tracejada.
  const escritas = horas.filter((h) => h.hora % 2 === 0).map((h) => r(h.temp));
  const limite = (t, nome, dy) => `<line class="qh-limite" x1="${esq}" x2="${L - dir}" y1="${yT(t)}" y2="${yT(t)}"/>
    <text class="eixo qh-limite-rotulo" x="${L - dir}" y="${yT(t) + dy}" text-anchor="end">${nome} ${r(t)}°</text>`;
  const limites = (r(maxDia) > Math.max(...escritas) ? limite(maxDia, "máx", -4) : "") + (r(minDia) < Math.min(...escritas) ? limite(minDia, "mín", 9) : "");
  const nota = maxDia - picoHoras >= 1 ? `<span class="qh-toque">Dia distante: a previsão por hora é menos detalhada, e a máxima de ${r(maxDia)}° pode cair entre as horas mostradas.</span>` : "";
  const hojeISO = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  const a = agoraBR(), agoraH = a.h + a.m / 60 - 0.5;
  const agora = data === hojeISO ? `<line class="agora" x1="${x(agoraH)}" x2="${x(agoraH)}" y1="26" y2="${cBase}"/>` : "";
  const resumo = `Temperatura de ${r(tmin)}° a ${r(tmax)}°. ${totalMm < 0.05 ? "Sem chuva prevista." : `Chuva total de ${mmBR(totalMm)} mm.`}`;

  caixa.innerHTML = `
    <div class="area-grafico qh">
      <svg viewBox="0 0 ${L} ${A}" role="img" aria-label="Previsão hora a hora. ${resumo}">
        <line class="grade" x1="${esq}" x2="${L - dir}" y1="${cBase}" y2="${cBase}"/>
        ${agora}${limites}
        <path class="qh-linha" d="${linha}" style="stroke:url(#qh-grad-${data})"/>
        <defs><linearGradient id="qh-grad-${data}" x1="0" y1="${tBase}" x2="0" y2="${tTopo}" gradientUnits="userSpaceOnUse">
          <stop offset="0" stop-color="${corTemp(tmin)}"/><stop offset="1" stop-color="${corTemp(tmax)}"/></linearGradient></defs>
        ${barras}${semChuva}${colunas.join("")}
        <line class="mira" y1="26" y2="${cBase}" x1="0" x2="0" visibility="hidden"/>
        <rect class="alvo" x="${esq}" y="0" width="${w}" height="${A}"/>
      </svg>
    </div>
    <p class="qh-leitura" aria-live="polite">Toque no gráfico para ver cada hora</p>
    <p class="q-horas-legenda"><span><span class="qh-chave-temp"></span>temperatura</span><span><span class="qh-chave-chuva"></span>chuva em cada hora</span>${nota}</p>`;

  const svg = caixa.querySelector("svg"), leitura = caixa.querySelector(".qh-leitura"), mira = caixa.querySelector(".mira");
  const mostrar = (ev) => {
    const b = svg.getBoundingClientRect();
    const px = ((ev.clientX - b.left) / b.width) * L;
    const hh = Math.max(0, Math.min(23, Math.floor(((px - esq) / w) * 24)));
    const h = horas.find((k) => k.hora === hh);
    if (!h) return;
    mira.setAttribute("x1", x(hh)); mira.setAttribute("x2", x(hh)); mira.setAttribute("visibility", "visible");
    leitura.innerHTML = `<strong>${hh}h</strong> · ${esc(tempoOMM(h.codigo, h.dia)[0])} · ${r(h.temp)}° · ${mmBR(h.mm)} mm${h.chance != null ? ` · chance ${h.chance}%` : ""}`;
  };
  svg.addEventListener("pointerdown", mostrar);
  svg.addEventListener("pointermove", mostrar);
}

// ---------- chuva por horário ----------
function renderizarChuva(ch) {
  const el = $("chuva");
  if (!ch || !ch.mm?.length) { el.innerHTML = ""; return; }
  const total = ch.mm.reduce((a, b) => a + b, 0);
  const n = ch.mm.length;
  const L = 320, A = 150, esq = 36, dir = 8, cima = 10, baixo = 22;
  const w = L - esq - dir, hgt = A - cima - baixo;
  const pico = Math.max(...ch.mm);
  const passo = pico <= 1 ? 0.25 : pico <= 2 ? 0.5 : pico <= 5 ? 1 : pico <= 10 ? 2 : 5;
  const topo = Math.max(1, Math.ceil(pico / passo) * passo);
  const x = (i) => esq + (i / (n - 1)) * w;
  const y = (v) => cima + hgt - (v / topo) * hgt;
  const pts = ch.mm.map((v, i) => [x(i), y(v)]);
  const linha = pts.reduce((d, [px, py], i) => {
    if (!i) return `M${px.toFixed(1)},${py.toFixed(1)}`;
    const [x0, y0] = pts[i - 1], cx = (x0 + px) / 2;
    return `${d} C${cx.toFixed(1)},${y0.toFixed(1)} ${cx.toFixed(1)},${py.toFixed(1)} ${px.toFixed(1)},${py.toFixed(1)}`;
  }, "");
  const area = `${linha} L${x(n - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`;
  const marcas = [];
  for (let v = 0; v <= topo + 1e-9; v += passo) marcas.push(v);
  const grade = marcas.map((v) => `<line class="grade" x1="${esq}" x2="${L - dir}" y1="${y(v)}" y2="${y(v)}"/>
    <text class="eixo" x="${esq - 5}" y="${y(v) + 3.5}" text-anchor="end">${v.toLocaleString("pt-BR")}${v === topo ? " mm" : ""}</text>`).join("");
  const horas = [0, 3, 6, 9, 12, 15, 18, 21].filter((hh) => hh < n).map((hh) =>
    `<text class="eixo" x="${x(hh)}" y="${A - 6}" text-anchor="middle">${hh}h</text>`).join("");
  const hojeISO = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  const a = agoraBR();
  const agoraH = a.h + a.m / 60;
  const agora = ch.dia === hojeISO ? `<line class="agora" x1="${x(agoraH)}" x2="${x(agoraH)}" y1="${cima}" y2="${y(0)}"/>
    <text class="eixo agora-rotulo" x="${x(agoraH) + 3}" y="${cima + 8}">agora</text>` : "";
  const linhasTabela = ch.mm.map((v, i) => `<tr><td>${i === 0 ? "até 0h" : `${i - 1}h–${i}h`}</td><td>${mmBR(v)} mm</td><td>${ch.chance[i] ?? "–"}%</td></tr>`).join("");

  el.innerHTML = `
    <div class="cartao grafico-chuva">
      <div class="cabeca"><span class="titulo-cartao">Chuva por horário</span>
        <span class="sutil">${total < 0.05 ? "sem chuva prevista" : `total <strong>${mmBR(total)} mm</strong>`}</span></div>
      <div class="area-grafico">
        <svg viewBox="0 0 ${L} ${A}" role="img" aria-label="Gráfico de chuva prevista em milímetros por hora. ${total < 0.05 ? "Sem chuva prevista." : `Total ${mmBR(total)} mm, pico de ${mmBR(pico)} mm.`}">
          <defs><linearGradient id="grad-chuva" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--chuva)" stop-opacity=".38"/><stop offset="1" style="stop-color:var(--chuva)" stop-opacity="0"/></linearGradient></defs>
          ${grade}${horas}
          <path class="chuva-area" d="${area}"/>
          <path class="chuva-linha" d="${linha}"/>
          ${agora}
          <line class="mira" y1="${cima}" y2="${y(0)}" x1="0" x2="0" visibility="hidden"/>
          <circle class="mira-ponto" r="4.5" visibility="hidden"/>
          <rect class="alvo" x="${esq}" y="0" width="${w}" height="${A}"/>
        </svg>
        <div class="dica" hidden></div>
      </div>
      <details class="tabela-chuva">
        <summary>Ver hora a hora</summary>
        <table><thead><tr><th>Horário</th><th>Chuva</th><th>Chance</th></tr></thead><tbody>${linhasTabela}</tbody></table>
      </details>
      <div class="fonte">mm de chuva em cada hora · modelo numérico via <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a></div>
    </div>`;

  const svg = el.querySelector("svg"), dica = el.querySelector(".dica");
  const mira = el.querySelector(".mira"), ponto = el.querySelector(".mira-ponto");
  const mostrar = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * L;
    const i = Math.max(0, Math.min(n - 1, Math.round(((px - esq) / w) * (n - 1))));
    mira.setAttribute("x1", x(i)); mira.setAttribute("x2", x(i)); mira.setAttribute("visibility", "visible");
    ponto.setAttribute("cx", x(i)); ponto.setAttribute("cy", y(ch.mm[i])); ponto.setAttribute("visibility", "visible");
    dica.innerHTML = `<strong>${i === 0 ? "até 0h" : `${i - 1}h às ${i}h`}</strong><br>${mmBR(ch.mm[i])} mm · chance ${ch.chance[i] ?? "–"}%`;
    dica.hidden = false;
    const fx = (x(i) / L) * r.width;
    dica.style.left = Math.max(0, Math.min(r.width - dica.offsetWidth, fx - dica.offsetWidth / 2)) + "px";
  };
  const esconder = () => { mira.setAttribute("visibility", "hidden"); ponto.setAttribute("visibility", "hidden"); dica.hidden = true; };
  svg.addEventListener("pointerdown", mostrar);
  svg.addEventListener("pointermove", mostrar);
  svg.addEventListener("pointerleave", esconder);
}

// ---------- favoritas ----------
function favoritas() { return ler(CHAVE_FAVORITAS, []); }

function atualizarFavoritas() {
  const favs = favoritas();
  const ehFav = cidade && favs.some((f) => f.id === cidade.id);
  $("btn-fav").classList.toggle("ligado", !!ehFav);
  $("btn-fav").setAttribute("aria-pressed", ehFav ? "true" : "false");
  $("btn-fav").title = ehFav ? "Remover das favoritas" : "Favoritar";
  $("favoritas").innerHTML = favs.map((f) =>
    `<button class="chip${cidade && f.id === cidade.id ? " ativa" : ""}" data-id="${f.id}">${esc(f.nome)} - ${esc(f.uf)}</button>`
  ).join("");
  // Casca Android: guarda as favoritas para a verificação de avisos em segundo plano.
  if (window.Android?.salvarFavoritas) window.Android.salvarFavoritas(JSON.stringify(favs));
}

function alternarFavorita() {
  if (!cidade) return;
  let favs = favoritas();
  favs = favs.some((f) => f.id === cidade.id)
    ? favs.filter((f) => f.id !== cidade.id)
    : [...favs, cidade];
  gravar(CHAVE_FAVORITAS, favs);
  atualizarFavoritas();
}

// ---------- busca ----------
function buscar(texto) {
  const t = semAcento(texto);
  if (t.length < 2) return [];
  const comeca = [], contem = [];
  for (const [id, nome, uf] of municipios) {
    const n = semAcento(nome);
    if (n.startsWith(t)) comeca.push({ id, nome, uf });
    else if (n.includes(t)) contem.push({ id, nome, uf });
    if (comeca.length >= 30) break;
  }
  return [...comeca, ...contem].slice(0, 30);
}

function abrirBusca() {
  $("campo-busca").value = "";
  $("resultados").innerHTML = "";
  $("dlg-busca").showModal();
  $("campo-busca").focus();
}

// ---------- GPS ----------
async function usarGPS() {
  if (!navigator.geolocation) return status("Este aparelho não oferece localização.", true);
  status("Obtendo sua localização…");
  navigator.geolocation.getCurrentPosition(async (pos) => {
    try {
      const { latitude, longitude } = pos.coords;
      const url = `${NOMINATIM}?format=jsonv2&zoom=10&accept-language=pt-BR&lat=${latitude}&lon=${longitude}`;
      const r = await baixarJSON(url);
      const end = r.address || {};
      const nome = end.city || end.town || end.village || end.municipality || "";
      const uf = (end["ISO3166-2-lvl4"] || "").replace("BR-", "");
      const achado = municipios.find(([, n, u]) => u === uf && semAcento(n) === semAcento(nome));
      if (!achado) return status(`Não reconheci o município "${nome}". Use a busca.`, true);
      gravar(CHAVE_COORD + achado[0], { lat: latitude, lon: longitude });
      carregar({ id: achado[0], nome: achado[1], uf: achado[2] });
    } catch (e) {
      status("Não consegui identificar o município pela localização.", true);
    }
  }, (err) => {
    status(err.code === 1 ? "Permissão de localização negada." : "Localização indisponível.", true);
  }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60 * 1000 });
}

// ---------- início ----------
function ligarEventos() {
  $("btn-cidade").addEventListener("click", abrirBusca);
  $("btn-gps").addEventListener("click", usarGPS);
  $("btn-fav").addEventListener("click", alternarFavorita);
  $("campo-busca").addEventListener("input", (e) => {
    $("resultados").innerHTML = buscar(e.target.value).map((m) =>
      `<li><button type="button" data-id="${m.id}" data-nome="${esc(m.nome)}" data-uf="${m.uf}">${esc(m.nome)} - ${m.uf}</button></li>`
    ).join("");
  });
  $("resultados").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    $("dlg-busca").close();
    carregar({ id: Number(b.dataset.id), nome: b.dataset.nome, uf: b.dataset.uf });
  });
  $("favoritas").addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b) return;
    const f = favoritas().find((x) => x.id === Number(b.dataset.id));
    if (f) carregar(f);
  });
}

// ---------- versão nova do site ----------
// O GitHub Pages deixa o celular guardar a página por 10 min, e o Android mantém o app aberto na memória.
// Por isso o app pergunta ao site qual é a versão atual (sem cache) e, se mudou, recarrega com um endereço novo.
let conferiuVersaoEm = 0;
async function conferirVersaoNova(forcar = false) {
  if (!forcar && Date.now() - conferiuVersaoEm < 60000) return false;
  conferiuVersaoEm = Date.now();
  try {
    const html = await (await fetch(`./?nv=${Date.now()}`, { cache: "no-store" })).text();
    const nova = html.match(/app\.js\?v=([\d.]+)/)?.[1];
    if (!nova || nova === VERSAO) return false;
    const u = new URL(location.href);
    if (u.searchParams.get("v") === nova) return false;   // trava: já recarregou para essa versão, não entra em ciclo
    u.searchParams.set("v", nova);                   // endereço novo = página nova, sem passar pelo cache
    location.replace(u.toString());
    return true;
  } catch { return false; }                          // sem internet: segue com a versão que tem
}

// ---------- tela do dia (#dia) ----------
// Tocar na área de agora abre a tela do dia; Voltar (seta ou botão do celular) retorna à principal no mesmo ponto.
let diaVeioDoApp = false, rolagemPrincipal = 0;
function aoMudarTela() {
  const dia = location.hash === "#dia";
  if ($("tela-dia").hidden === !dia) return;
  $("tela-dia").hidden = !dia;
  $("tela-principal").hidden = dia;
  document.body.classList.toggle("dia-aberto", dia);
  window.scrollTo(0, dia ? 0 : rolagemPrincipal);
}
function fecharDia() {
  if (location.hash !== "#dia") return;
  if (diaVeioDoApp) history.back();
  else { history.replaceState(null, "", location.pathname + location.search); aoMudarTela(); }
}
function ligarTelas() {
  $("agora").addEventListener("click", (e) => { if (e.target.closest(".agora-link")) rolagemPrincipal = window.scrollY; });
  $("dia-voltar").addEventListener("click", fecharDia);
  window.addEventListener("hashchange", () => { diaVeioDoApp = location.hash === "#dia"; aoMudarTela(); });
  aoMudarTela();
}

// ---------- puxar para atualizar ----------
// Com a tela no topo, arrastar para baixo puxa o círculo com seta; soltando depois do limite, recarrega tudo.
const PUXAR_LIMITE = 70, PUXAR_MAX = 110;
let atualizandoTela = false;
function ligarPuxar() {
  const ind = $("puxar");
  let y0 = null, dist = 0;
  const podePuxar = () => window.scrollY <= 0 && !atualizandoTela && cidade
    && !document.body.classList.contains("radar-aberto") && !$("dlg-busca").open;
  const mostrar = (d, girar) => {
    ind.style.setProperty("--puxado", `${d}px`);
    ind.style.setProperty("--giro", `${girar}deg`);
    ind.classList.toggle("pronto", d >= PUXAR_LIMITE);
  };
  window.addEventListener("touchstart", (e) => {
    y0 = e.touches.length === 1 && podePuxar() ? e.touches[0].clientY : null;
    dist = 0;
  }, { passive: true });
  window.addEventListener("touchmove", (e) => {
    if (y0 == null) return;
    const dy = e.touches[0].clientY - y0;
    if (dy <= 0 || window.scrollY > 0) { if (dist) { dist = 0; mostrar(0, 0); ind.classList.remove("visivel"); } return; }
    dist = Math.min(PUXAR_MAX, dy * 0.5);          // resistência: o círculo anda metade do dedo
    ind.classList.add("visivel");
    ind.classList.remove("solto");
    mostrar(dist, dist * 3.2);
    if (e.cancelable) e.preventDefault();           // segura a página parada enquanto puxa
  }, { passive: false });
  const soltar = async () => {
    if (y0 == null) return;
    y0 = null;
    ind.classList.add("solto");
    if (dist < PUXAR_LIMITE) { mostrar(0, 0); ind.classList.remove("visivel"); dist = 0; return; }
    dist = 0;
    atualizandoTela = true;
    mostrar(60, 0);
    ind.classList.add("girando");
    try { if (!(await conferirVersaoNova(true))) await carregar(cidade); } finally {
      atualizandoTela = false;
      ind.classList.remove("girando", "pronto", "visivel");
      mostrar(0, 0);
    }
  };
  window.addEventListener("touchend", soltar);
  window.addEventListener("touchcancel", soltar);
}

async function iniciar() {
  $("versao").textContent = `v${VERSAO}`;
  ligarEventos();
  ligarTelas();
  ligarPuxar();
  conferirVersaoNova(true);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) conferirVersaoNova(); });
  aplicarFundo("parcial", ehNoite(agoraBR()));   // até a previsão chegar
  setInterval(() => { const r = $("relogio"); if (r) r.textContent = agoraBR().hora; }, 30000);
  try {
    await carregarMunicipios();
  } catch {
    status("Não consegui carregar a lista de municípios.", true);
  }
  const salva = ler(CHAVE_CIDADE, null);
  if (salva) carregar(salva);
  else { status("Escolha uma cidade ou toque em 📍 para usar sua localização."); abrirBusca(); }
}

iniciar();
