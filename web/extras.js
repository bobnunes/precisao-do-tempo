// Nimbus: recursos da v0.10.0 em diante, separados do app.js.
// Chuva chegando, vento e sensação, pressão atmosférica (v0.11.0), UV e qualidade do ar, sol e lua, suas cidades,
// compartilhar a previsão, tela de notificações (só no APK) e funcionamento sem internet.
// Usa as funções globais do app.js ($, esc, ler, gravar, baixarJSON, coordenadas, agoraBR...).
"use strict";

const QUALIDADE_AR = "https://air-quality-api.open-meteo.com/v1/air-quality";
const CHAVE_EXTRA = "pdt:extra:";   // + código IBGE: {proxima, ar, quando}
const CHAVE_MINI = "pdt:mini:";     // + código IBGE: {previsao, quando}, para "Suas cidades"
let ultimos = null;                 // {c, dados}: o que está na tela, para compartilhar

// ---------- ponto de entrada: chamado pelo app.js ao fim de cada atualização ----------
async function carregarExtras(c, dados) {
  ultimos = { c, dados };
  const base = baseDoDia(dados.previsao);
  renderizarSolLua(base);
  if (!$("btn-compartilhar")) $("agora").insertAdjacentHTML("beforeend",
    `<button type="button" id="btn-compartilhar" class="btn-compartilhar" aria-label="Compartilhar a previsão como imagem">
      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13"/></svg>Compartilhar</button>`);
  renderizarVento(dados.chuva);
  renderizarUvAr(dados.chuva, null);

  coordenadas(c).then(({ lat, lon }) => { try { window.Android?.salvarLocal?.(lat, lon); } catch { /* APK antigo */ } }).catch(() => {});

  const salvo = ler(CHAVE_EXTRA + c.id, null);
  if (salvo?.pressao && Date.now() - (salvo.quandoPressao || 0) < 3 * 3600000) renderizarPressao(salvo.pressao);
  const [prox, ar, pres] = await Promise.allSettled([chuvaProxima(c), qualidadeDoAr(c), pressaoAtmosferica(c)]);
  if (cidade?.id !== c.id) return;                     // trocou de cidade enquanto baixava
  const extra = {
    proxima: prox.status === "fulfilled" ? prox.value : salvo?.proxima,
    ar: ar.status === "fulfilled" ? ar.value : salvo?.ar,
    quando: prox.status === "fulfilled" ? Date.now() : salvo?.quando,
    pressao: pres.status === "fulfilled" ? pres.value : salvo?.pressao,
    quandoPressao: pres.status === "fulfilled" ? Date.now() : salvo?.quandoPressao,
  };
  gravar(CHAVE_EXTRA + c.id, extra);
  // Chuva de 15 em 15 min só vale se for recente; dado velho engana mais do que ajuda.
  renderizarChuvaAgora(extra.quando && Date.now() - extra.quando < 45 * 60000 ? extra.proxima : null);
  renderizarUvAr(dados.chuva, extra.ar);
  // Pressão de mais de 3 h atrás já não diz se está subindo ou descendo agora.
  renderizarPressao(extra.quandoPressao && Date.now() - extra.quandoPressao < 3 * 3600000 ? extra.pressao : null);
  renderizarCidades();
  if (typeof carregarMais === "function") carregarMais(c, dados);
}

function limparExtras() {
  for (const id of ["chuva-agora", "vento", "pressao", "uv-ar", "sol-lua", "cidades"]) $(id).innerHTML = "";
  if (typeof limparMais === "function") limparMais();
}

function baseDoDia(prev) {
  if (!prev) return null;
  const datas = Object.keys(prev).sort((a, b) => dataBR(a) - dataBR(b));
  const hoje = prev[datas[0]];
  const base = hoje.manha || hoje.tarde || hoje.noite || hoje;
  const atual = hoje[periodoAtual(agoraBR().h)] || base;
  const ps = ["manha", "tarde", "noite"].map((p) => hoje[p]).filter(Boolean);
  return {
    data: datas[0], base, atual,
    max: ps.length ? Math.max(...ps.map((p) => p.temp_max)) : base.temp_max,
    min: ps.length ? Math.min(...ps.map((p) => p.temp_min)) : base.temp_min,
  };
}

// ---------- chuva chegando (Open-Meteo, de 15 em 15 minutos, próximas 3 h) ----------
async function chuvaProxima(c) {
  const { lat, lon } = await coordenadas(c);
  const r = await baixarJSON(`${OPEN_METEO}?latitude=${lat}&longitude=${lon}&minutely_15=precipitation&forecast_minutely_15=12&timezone=America%2FSao_Paulo`);
  const m = r.minutely_15 || {};
  return { hora: (m.time || []).map((t) => t.slice(11, 16)), mm: (m.precipitation || []).map((v) => v ?? 0) };
}

const MOLHADO = 0.1;   // mm em 15 min (~0,4 mm/h): abaixo disso, é garoa que mal molha
function intensidade(mm15) { const h = mm15 * 4; return h < 2.5 ? "fraca" : h < 10 ? "moderada" : "forte"; }
function minutosAte(hhmm) {
  const [h, m] = hhmm.split(":").map(Number), a = agoraBR();
  let d = h * 60 + m - (a.h * 60 + a.m);
  if (d < -720) d += 1440;
  return d;
}

function textoChuvaProxima(p) {
  if (!p?.mm?.length) return null;
  const molhado = (v) => v >= MOLHADO;
  if (molhado(p.mm[0])) {
    const fim = p.mm.findIndex((v) => !molhado(v));
    const pico = Math.max(...p.mm.slice(0, fim < 0 ? undefined : fim));
    return { chovendo: true, texto: fim < 0 ? `Chovendo agora (${intensidade(pico)}) · continua pelas próximas 3 horas`
      : `Chovendo agora (${intensidade(pico)}) · deve parar por volta das ${p.hora[fim]}` };
  }
  const ini = p.mm.findIndex(molhado);
  if (ini < 0) return { chovendo: false, seco: true, texto: "Sem chuva prevista nas próximas 3 horas" };
  const fim = p.mm.findIndex((v, i) => i > ini && !molhado(v));
  const pico = Math.max(...p.mm.slice(ini, fim < 0 ? undefined : fim));
  const min = minutosAte(p.hora[ini]);
  const em = min <= 15 ? "nos próximos minutos" : `em cerca de ${min < 60 ? `${Math.round(min / 5) * 5} min` : `${Math.floor(min / 60)} h${min % 60 >= 10 ? ` ${Math.round(min % 60 / 5) * 5}` : ""}`}`;
  return { chovendo: false, texto: `Chuva ${intensidade(pico)} deve começar por volta das ${p.hora[ini]} (${em})` };
}

function renderizarChuvaAgora(p) {
  const t = textoChuvaProxima(p);
  $("chuva-agora").innerHTML = !t ? "" : `
    <a class="chuva-agora${t.seco ? " seco" : ""}" href="#radar" aria-label="${esc(t.texto)}. Abrir o radar">
      ${icone(t.seco ? "check" : "gota", "ico ca-ico")}
      <span>${esc(t.texto)}</span>
      <svg class="ico ca-seta" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
    </a>`;
}

// ---------- vento e sensação térmica (Open-Meteo, por hora) ----------
const RUMOS = ["norte", "nordeste", "leste", "sudeste", "sul", "sudoeste", "oeste", "noroeste"];
const RUMO_CURTO = ["N", "NE", "L", "SE", "S", "SO", "O", "NO"];
const rumo = (graus) => Math.round(((graus % 360) + 360) % 360 / 45) % 8;

function renderizarVento(ch) {
  const el = $("vento");
  if (!ch?.sensacao?.length || !ch?.vento?.length) { el.innerHTML = ""; return; }
  const h = Math.min(agoraBR().h, ch.vento.length - 1);
  const r = Math.round;
  const horas = [0, 3, 6, 9, 12, 15, 18, 21].filter((i) => i < ch.vento.length);
  const atualCol = horas.reduce((m, i) => (i <= h ? i : m), 0);
  el.innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Vento e sensação térmica</span>
        <span class="sutil">agora <strong>parece ${r(ch.sensacao[h])}°</strong></span></div>
      <p class="vento-resumo">Vento de <strong>${r(ch.vento[h])} km/h</strong> vindo do ${RUMOS[rumo(ch.direcao[h])]}, rajadas de até <strong>${r(ch.rajada[h])} km/h</strong></p>
      <div class="vento-horas" role="table" aria-label="Sensação térmica e vento a cada 3 horas">
        ${horas.map((i) => `
          <div class="vh${i === atualCol ? " atual" : ""}" role="row" aria-label="${i}h: sensação ${r(ch.sensacao[i])}°, vento ${r(ch.vento[i])} km/h do ${RUMOS[rumo(ch.direcao[i])]}, rajadas ${r(ch.rajada[i])} km/h">
            <span class="vh-hora">${i}h</span>
            <span class="vh-sens">${r(ch.sensacao[i])}°</span>
            <svg class="vh-seta" viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(${(ch.direcao[i] + 180) % 360}deg)"><path d="M12 20V5M6.5 10.5 12 5l5.5 5.5"/></svg>
            <span class="vh-dir">${RUMO_CURTO[rumo(ch.direcao[i])]}</span>
            <span class="vh-vel">${r(ch.vento[i])}</span>
            <span class="vh-raj">${r(ch.rajada[i])}</span>
          </div>`).join("")}
      </div>
      <div class="vh-legenda"><span>sensação</span><span>vento · rajada (km/h)</span></div>
      <div class="fonte">a seta aponta para onde o vento sopra · modelo numérico via <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a></div>
    </div>`;
}

// ---------- pressão atmosférica (Open-Meteo, por hora, ao nível do mar) ----------
// No Brasil a pressão sobe e desce uns 2 a 3 hPa todo dia sozinha (maré atmosférica: picos perto
// das 10h e 22h, vales perto das 4h e 16h). Comparar com 12 h atrás cancela esse vaivém e mostra
// a mudança que vem do tempo de verdade.
// Uma só consulta por hora para pressão, conforto, visibilidade, ontem x hoje e mudança brusca (v0.12.0).
// Índices de "daily": 0 = ontem, 1 = hoje, 2 = amanhã, 3 = depois de amanhã.
const memoHoras = new Map();   // id da cidade -> {quando, promessa}
function horasDoDia(c) {
  const m = memoHoras.get(c.id);
  if (m && Date.now() - m.quando < 5 * 60000) return m.promessa;
  const promessa = coordenadas(c).then(({ lat, lon }) => baixarJSON(`${OPEN_METEO}?latitude=${lat}&longitude=${lon}`
    + "&hourly=pressure_msl,dew_point_2m,relative_humidity_2m,visibility,cloud_cover_low,temperature_2m"
    + "&daily=temperature_2m_max,temperature_2m_min,relative_humidity_2m_min"
    + "&past_days=1&forecast_days=3&timezone=America%2FSao_Paulo"));
  promessa.catch(() => memoHoras.delete(c.id));
  memoHoras.set(c.id, { quando: Date.now(), promessa });
  return promessa;
}
// Posição da hora atual (Brasília) na lista "hourly" do Open-Meteo.
function indiceAgora(h) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { i: (h.time || []).indexOf(`${p.year}-${p.month}-${p.day}T${p.hour}:00`), hora: Number(p.hour) };
}

async function pressaoAtmosferica(c) {
  const h = (await horasDoDia(c)).hourly || {};
  const { i, hora } = indiceAgora(h);
  const v = h.pressure_msl || [];
  if (i < 12 || v[i] == null || v[i - 12] == null) throw new Error("sem pressão");
  // de 12 h atrás até 12 h à frente, para o gráfico; o índice 12 é "agora"
  return { hora, serie: v.slice(i - 12, i + 13).map((x) => x ?? null) };
}

// [limite da variação em 12 h (hPa), nome, seta]
const TENDENCIAS = [[-5, "Caindo rápido", "↓"], [-2, "Caindo", "↘"], [2, "Estável", "→"], [5, "Subindo", "↗"], [Infinity, "Subindo rápido", "↑"]];
function significadoPressao(atual, delta) {
  const nivelP = atual >= 1020 ? "alta" : atual <= 1008 ? "baixa" : "normal";
  if (delta <= -5) return ["O tempo deve piorar logo.", "Queda rápida costuma anunciar frente fria ou temporal: chuva, vento forte e, às vezes, trovoadas nas próximas horas."];
  if (delta <= -2) return ["O tempo tende a piorar.", "Com a pressão caindo, as nuvens aumentam e a chance de chuva cresce ao longo do dia."];
  if (delta >= 5) return ["O tempo deve melhorar, mas com vento.", "Subida rápida costuma vir depois da passagem de uma frente: o céu abre, a temperatura cai e pode ventar forte."];
  if (delta >= 2) return ["O tempo tende a melhorar.", "Com a pressão subindo, o ar fica mais seco e estável: menos nuvens e menos chance de chuva."];
  if (nivelP === "alta") return ["O tempo firme deve continuar.", "Pressão alta e parada indica ar estável: céu mais limpo e pouca chance de chuva."];
  if (nivelP === "baixa") return ["O tempo instável deve continuar.", "Pressão baixa e parada favorece nuvens e pancadas de chuva, principalmente à tarde."];
  return ["Sem mudança grande à vista.", "A pressão está normal e sem variação: o tempo deve seguir parecido com o de agora."];
}

function renderizarPressao(dado) {
  const el = $("pressao");
  const s = dado?.serie || [];
  if (s.length < 13 || s[12] == null || s[0] == null) { el.innerHTML = ""; return; }
  const atual = s[12], delta = atual - s[0];
  const [, nome, seta] = TENDENCIAS.find(([lim]) => delta <= lim);
  const [frase, explica] = significadoPressao(atual, delta);
  const futuro = s.slice(12).filter((x) => x != null);
  const dFut = futuro.length > 1 ? futuro.at(-1) - atual : null;
  const proximas = dFut == null ? "" : Math.abs(dFut) < 2 ? "Nas próximas 12 horas deve ficar estável." :
    dFut > 0 ? "Nas próximas 12 horas deve continuar subindo." : "Nas próximas 12 horas deve continuar caindo.";
  const fmt = (x, d = 0) => x.toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: false });
  // gráfico pequeno: 12 h antes (linha cheia), 12 h depois (tracejada)
  const W = 300, H = 64, val = s.filter((x) => x != null);
  let lo = Math.min(...val), hi = Math.max(...val);
  if (hi - lo < 8) { const m = (hi + lo) / 2; lo = m - 4; hi = m + 4; }   // escala mínima de 8 hPa: variação pequena parece pequena
  const X = (i) => 6 + (i / 24) * (W - 12), Y = (x) => 6 + (1 - (x - lo) / (hi - lo)) * (H - 12);
  const linha = (a, b) => s.slice(a, b + 1).map((x, k) => (x == null ? "" : `${k ? "L" : "M"}${X(a + k).toFixed(1)} ${Y(x).toFixed(1)}`)).join(" ");
  const hAntes = (dado.hora + 12) % 24, hDepois = (dado.hora + 12) % 24;
  el.innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Pressão atmosférica</span><span class="sutil">agora</span></div>
      <div class="pres-topo">
        <div class="nivel-num"><strong>${fmt(atual)}</strong><span class="pres-un">hPa</span></div>
        <span class="pres-tend" aria-label="${nome}: ${delta >= 0 ? "mais" : "menos"} ${fmt(Math.abs(delta), 1)} hectopascais que 12 horas atrás">
          <b aria-hidden="true">${seta}</b>${nome}<small>${delta >= 0 ? "+" : "−"}${fmt(Math.abs(delta), 1)} hPa em 12 h</small></span>
      </div>
      <svg class="pres-graf" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Pressão de 12 horas atrás até 12 horas à frente: ${fmt(s[0])} hPa às ${hAntes}h, ${fmt(atual)} hPa agora${s[24] != null ? `, ${fmt(s[24])} hPa às ${hDepois}h` : ""}">
        <path class="pres-passado" d="${linha(0, 12)}"/>
        <path class="pres-futuro" d="${linha(12, 24)}"/>
        <circle cx="${X(12)}" cy="${Y(atual)}" r="4.5" class="pres-ponto"/>
      </svg>
      <div class="pres-eixo"><span>${hAntes}h${dado.hora < 12 ? " · ontem" : ""}</span><span>agora</span><span>${hDepois}h${dado.hora >= 12 ? " · amanhã" : ""}</span></div>
      <p class="pres-frase"><strong>${frase}</strong> ${explica}</p>
      ${proximas ? `<p class="pres-prox">${proximas}</p>` : ""}
      <details class="pres-ajuda"><summary>Como ler a pressão</summary>
        <p>A pressão é o peso do ar sobre a cidade. <strong>Subindo</strong>, o ar desce e seca, e o tempo tende a firmar. <strong>Caindo</strong>, o ar sobe e forma nuvens, e o tempo tende a piorar. Quanto mais rápida a mudança, mais rápida e forte a mudança no tempo.</p>
        <p>Valores ao nível do mar: perto de 1013 hPa é normal; acima de 1020 hPa é alta (tempo firme); abaixo de 1008 hPa é baixa (tempo instável).</p>
        <p>A comparação é com 12 horas atrás porque a pressão sobe e desce um pouco todo dia sozinha, sem mudar o tempo.</p>
      </details>
      <div class="fonte">modelo numérico via <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> · linha tracejada = previsão</div>
    </div>`;
}

// ---------- índice UV e qualidade do ar ----------
const NIVEIS_UV = [[2, "Baixo", "#a6d672"], [5, "Moderado", "#ffd166"], [7, "Alto", "#ffa24c"], [10, "Muito alto", "#ff6b5b"], [Infinity, "Extremo", "#c77dff"]];
const NIVEIS_AR = [[20, "Boa", "#a6d672"], [40, "Razoável", "#d8e06a"], [60, "Moderada", "#ffbf69"], [80, "Ruim", "#ff8a5c"], [100, "Muito ruim", "#e0607e"], [Infinity, "Péssima", "#b36bd6"]];
const nivel = (tabela, v) => tabela.find(([lim]) => v <= lim);

async function qualidadeDoAr(c) {
  const { lat, lon } = await coordenadas(c);
  const r = await baixarJSON(`${QUALIDADE_AR}?latitude=${lat}&longitude=${lon}&current=european_aqi,pm2_5,pm10&timezone=America%2FSao_Paulo`);
  const x = r.current || {};
  if (x.european_aqi == null) throw new Error("sem índice");
  return { indice: Math.round(x.european_aqi), pm25: x.pm2_5, pm10: x.pm10 };
}

function renderizarUvAr(ch, ar) {
  const el = $("uv-ar");
  const uv = (ch?.uv || []).map((v) => v ?? 0);
  if (!uv.length && !ar) { el.innerHTML = ""; return; }
  let uvHtml = `<div class="titulo-cartao">Índice UV</div><div class="nivel-num"><strong>–</strong></div><small class="sutil">sem dado</small>`;
  if (uv.length) {
    const max = Math.max(...uv), hMax = uv.indexOf(max), [, nome, cor] = nivel(NIVEIS_UV, Math.round(max));
    const altas = uv.map((v, i) => (v >= 3 ? i : -1)).filter((i) => i >= 0);
    const protetor = altas.length ? `Use protetor das ${altas[0]}h às ${altas.at(-1) + 1}h` : "Não precisa de protetor hoje";
    uvHtml = `<div class="titulo-cartao">Índice UV</div>
      <div class="nivel-num"><strong>${Math.round(max)}</strong><span class="nivel-nome"><i style="background:${cor}"></i>${nome}</span></div>
      <small class="sutil">máximo hoje, por volta das ${hMax}h</small>
      <small class="nivel-dica">${protetor}</small>`;
  }
  let arHtml = `<div class="titulo-cartao">Qualidade do ar</div><div class="nivel-num"><strong>–</strong></div><small class="sutil">carregando…</small>`;
  if (ar) {
    const [, nome, cor] = nivel(NIVEIS_AR, ar.indice);
    const pm = ar.pm25 != null ? `PM2,5: ${ar.pm25.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} µg/m³` : "";
    arHtml = `<div class="titulo-cartao">Qualidade do ar</div>
      <div class="nivel-num"><strong>${ar.indice}</strong><span class="nivel-nome"><i style="background:${cor}"></i>${nome}</span></div>
      <small class="sutil">agora · índice europeu (0 a 100+)</small>
      <small class="nivel-dica">${pm}</small>`;
  }
  el.innerHTML = `<div class="dupla">
    <div class="cartao nivel-cartao">${uvHtml}</div>
    <div class="cartao nivel-cartao">${arHtml}</div>
  </div>
  <p class="fonte-solta">UV e qualidade do ar: modelos numéricos via Open-Meteo (CAMS)</p>`;
}

// ---------- sol e lua ----------
const hm = (s) => { const m = /(\d{1,2})h(\d{2})/.exec(s || ""); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const LUA = 29.530588853;                      // dias do ciclo da Lua
const LUA_NOVA_REF = Date.UTC(2000, 0, 6, 18, 14);
const FASES = ["Lua nova", "Lua crescente", "Quarto crescente", "Lua crescente", "Lua cheia", "Lua minguante", "Quarto minguante", "Lua minguante"];

function idadeDaLua(t = Date.now()) {
  return ((((t - LUA_NOVA_REF) / 86400000) % LUA) + LUA) % LUA;
}

// Desenho da Lua como se vê do Brasil (hemisfério sul: a crescente acende do lado esquerdo).
function desenhoLua(idade) {
  const ang = (2 * Math.PI * idade) / LUA, luz = (1 - Math.cos(ang)) / 2;
  const R = 18, rx = Math.abs(Math.cos(ang)) * R;
  const crescente = idade < LUA / 2;
  const corpo = `M24 ${24 - R} A${R} ${R} 0 0 1 24 ${24 + R} A${rx.toFixed(2)} ${R} 0 0 ${luz > 0.5 ? 1 : 0} 24 ${24 - R}Z`;
  return `<svg class="lua" viewBox="0 0 48 48" aria-hidden="true">
    <circle cx="24" cy="24" r="${R}" class="lua-escura"/>
    ${luz > 0.02 ? `<path d="${corpo}" class="lua-clara"${crescente ? ' transform="matrix(-1 0 0 1 48 0)"' : ""}/>` : ""}
  </svg>`;
}

function renderizarSolLua(d) {
  const el = $("sol-lua");
  const nascer = hm(d?.base?.nascer), ocaso = hm(d?.base?.ocaso);
  const idade = idadeDaLua(), luz = Math.round(((1 - Math.cos((2 * Math.PI * idade) / LUA)) / 2) * 100);
  const fase = FASES[Math.floor((idade / LUA) * 8 + 0.5) % 8];
  const ateCheia = ((LUA / 2 - idade) + LUA) % LUA, ateNova = LUA - idade;
  const proxima = (dias, nome) => {
    const dt = new Date(Date.now() + dias * 86400000);
    return `${nome} em ${dt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" })}`;
  };
  const prox = ateCheia < ateNova ? proxima(ateCheia, "Lua cheia") : proxima(ateNova, "Lua nova");

  let sol = "";
  if (nascer != null && ocaso != null && ocaso > nascer) {
    const a = agoraBR(), agora = a.h * 60 + a.m;
    const f = (agora - nascer) / (ocaso - nascer);
    const dur = ocaso - nascer;
    const W = 300, cx = 150, base = 96, rx = 128, ry = 74;
    const ponto = (t) => { const th = Math.PI * (1 - t); return [cx + rx * Math.cos(th), base - ry * Math.sin(th)]; };
    const [sx, sy] = ponto(Math.min(1, Math.max(0, f)));
    const dia = f >= 0 && f <= 1;
    const legenda = dia ? `${Math.floor((ocaso - agora) / 60)} h ${(ocaso - agora) % 60} min de sol ainda`
      : f < 0 ? `o sol nasce às ${d.base.nascer}` : `o sol se pôs às ${d.base.ocaso}`;
    sol = `
      <svg class="arco-sol" viewBox="0 0 ${W} 112" role="img" aria-label="Sol: nasce às ${esc(d.base.nascer)}, se põe às ${esc(d.base.ocaso)}. ${legenda}">
        <path d="M${cx - rx} ${base} A${rx} ${ry} 0 0 1 ${cx + rx} ${base}" class="arco-trilho"/>
        ${dia ? `<path d="M${cx - rx} ${base} A${rx} ${ry} 0 0 1 ${sx.toFixed(1)} ${sy.toFixed(1)}" class="arco-feito"/>` : ""}
        <line x1="6" x2="${W - 6}" y1="${base}" y2="${base}" class="arco-horizonte"/>
        ${dia ? `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="9" class="arco-sol-bola"/>` : ""}
      </svg>
      <div class="sol-linha">
        <span>${icone("nascer")}<strong>${esc(d.base.nascer)}</strong><small>nascer</small></span>
        <span class="sol-meio"><strong>${Math.floor(dur / 60)} h ${dur % 60} min</strong><small>${legenda}</small></span>
        <span>${icone("ocaso")}<strong>${esc(d.base.ocaso)}</strong><small>pôr do sol</small></span>
      </div>`;
  }
  el.innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Sol e lua</span></div>
      ${sol}
      <div class="lua-linha">
        ${desenhoLua(idade)}
        <div><strong>${fase}</strong><small>${luz}% iluminada · ${prox}</small></div>
      </div>
      <div class="fonte">nascer e pôr do sol: INMET · fase da lua calculada no app</div>
    </div>`;
}

// ---------- suas cidades (favoritas, lado a lado) ----------
async function previsaoMini(f) {
  const salvo = ler(CHAVE_MINI + f.id, null) || ler(CHAVE_CACHE + f.id, null);
  if (salvo?.previsao && Date.now() - (salvo.quando || 0) < 30 * 60000) return salvo.previsao;
  try {
    const p = (await baixarJSON(`${INMET}/previsao/${f.id}`))[f.id];
    if (p) { gravar(CHAVE_MINI + f.id, { previsao: p, quando: Date.now() }); return p; }
  } catch { /* sem rede: usa o que tiver */ }
  return salvo?.previsao || null;
}

async function renderizarCidades() {
  const el = $("cidades");
  const outras = favoritas().filter((f) => f.id !== cidade?.id);
  if (!outras.length) { el.innerHTML = ""; return; }
  const linhas = await Promise.all(outras.map(async (f) => ({ f, d: baseDoDia(await previsaoMini(f)) })));
  el.innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Suas cidades</span><span class="sutil">agora · máx · mín</span></div>
      <ul class="cidades-lista" role="list">
        ${linhas.map(({ f, d }) => `<li><button type="button" class="cidade-linha" data-id="${f.id}">
          <span class="cl-nome">${esc(f.nome)}<small>${esc(f.uf)}${d ? ` · ${esc(d.atual.resumo)}` : ""}</small></span>
          ${d ? `<img src="${esc(d.atual.icone)}" alt="">
          <span class="cl-temp">${d.atual.temp_max}°</span>
          <span class="cl-mm"><strong>${d.max}°</strong> ${d.min}°</span>` : `<span class="cl-mm">sem dados</span>`}
        </button></li>`).join("")}
      </ul>
      <div class="fonte">toque numa cidade para abri-la · favorite cidades com a estrela no topo</div>
    </div>`;
}

// ---------- compartilhar a previsão como imagem ----------
function carregarImagem(src) {
  return new Promise((ok, erro) => { const i = new Image(); i.onload = () => ok(i); i.onerror = erro; i.src = src; });
}
function quebrarTexto(ctx, texto, largura) {
  const linhas = []; let linha = "";
  for (const p of texto.split(" ")) {
    const t = linha ? `${linha} ${p}` : p;
    if (ctx.measureText(t).width > largura && linha) { linhas.push(linha); linha = p; } else linha = t;
  }
  if (linha) linhas.push(linha);
  return linhas;
}

async function gerarImagem() {
  const { c, dados } = ultimos;
  const d = baseDoDia(dados.previsao);
  const W = 1080, H = 1350, cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const x = cv.getContext("2d");
  try {
    const fundo = await carregarImagem(fundoAtual);
    const s = Math.max(W / fundo.width, H / fundo.height);
    x.drawImage(fundo, (W - fundo.width * s) / 2, (H - fundo.height * s) / 2, fundo.width * s, fundo.height * s);
  } catch { x.fillStyle = "#0b1016"; x.fillRect(0, 0, W, H); }
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "rgba(6,10,16,.62)"); g.addColorStop(.45, "rgba(6,10,16,.25)"); g.addColorStop(1, "rgba(6,10,16,.8)");
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = "#f5f8fb"; x.shadowColor = "rgba(0,0,0,.45)"; x.shadowBlur = 12;
  const fonte = (peso, tam) => `${peso} ${tam}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;

  x.font = fonte(700, 76); x.fillText(c.nome, 72, 150);
  x.font = fonte(400, 38); x.fillStyle = "#dbe4ec";
  x.fillText(`${c.uf} · ${d.data.slice(0, 5)} · ${(d.base.dia_semana || "").split("-")[0]}`, 72, 208);

  try { const ic = await carregarImagem(d.atual.icone); x.drawImage(ic, 64, 300, 200, 200); } catch { /* sem ícone */ }
  x.fillStyle = "#f5f8fb"; x.font = fonte(200, 250); x.fillText(`${d.atual.temp_max}°`, 290, 485);
  x.font = fonte(400, 46);
  const linhas = quebrarTexto(x, d.atual.resumo, W - 144).slice(0, 3);
  linhas.forEach((l, i) => x.fillText(l, 72, 600 + i * 60));
  x.font = fonte(600, 46); x.fillText(`Máx ${d.max}°   Mín ${d.min}°`, 72, 600 + linhas.length * 60 + 40);

  const dias = (dados.quinze || []).slice(1, 6);
  if (dias.length) {
    const y0 = 940, h = 260, pad = 72, w = W - pad * 2;
    x.shadowBlur = 0; x.fillStyle = "rgba(14,22,30,.55)";
    x.beginPath(); x.roundRect(pad, y0, w, h, 36); x.fill();
    const col = w / dias.length;
    dias.forEach((dia, i) => {
      const [a, m, dd] = dia.data.split("-").map(Number), cx = pad + col * i + col / 2;
      x.textAlign = "center"; x.fillStyle = "#f5f8fb";
      x.font = fonte(600, 38); x.fillText(DIAS_SEMANA[new Date(a, m - 1, dd).getDay()], cx, y0 + 70);
      x.font = fonte(400, 28); x.fillStyle = "#c2cdd6"; x.fillText(`${String(dd).padStart(2, "0")}/${String(m).padStart(2, "0")}`, cx, y0 + 110);
      x.font = fonte(600, 44); x.fillStyle = "#f5f8fb"; x.fillText(`${Math.round(dia.max)}°`, cx, y0 + 180);
      x.font = fonte(400, 36); x.fillStyle = "#c2cdd6"; x.fillText(`${Math.round(dia.min)}°`, cx, y0 + 228);
    });
    x.textAlign = "left";
  }
  x.shadowBlur = 8; x.fillStyle = "#dbe4ec"; x.font = fonte(500, 30);
  x.fillText("Nimbus · previsão do INMET e Open-Meteo", 72, H - 60);
  return cv;
}

async function compartilhar() {
  if (!ultimos?.dados?.previsao) { status("Espere a previsão carregar para compartilhar.", true); return; }
  const botao = $("btn-compartilhar");
  botao.disabled = true;
  try {
    const cv = await gerarImagem();
    const texto = `Previsão para ${ultimos.c.nome} - ${ultimos.c.uf}, pelo Nimbus`;
    if (window.Android?.compartilharImagem) { window.Android.compartilharImagem(cv.toDataURL("image/png"), texto); return; }
    const blob = await new Promise((ok) => cv.toBlob(ok, "image/png"));
    const arq = new File([blob], "previsao-nimbus.png", { type: "image/png" });
    if (navigator.canShare?.({ files: [arq] })) { await navigator.share({ files: [arq], text: texto }); return; }
    const a = document.createElement("a");                    // sem compartilhamento: baixa a imagem
    a.href = URL.createObjectURL(blob); a.download = arq.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) {
    if (e?.name !== "AbortError") status("Não consegui gerar a imagem para compartilhar.", true);
  } finally { botao.disabled = false; }
}

// ---------- notificações (só existem no APK 1.3.0 em diante) ----------
function lerNotificacoes() {
  try { return JSON.parse(window.Android.lerNotificacoes()); } catch { return null; }
}
function mostrarEstadoNotificacoes() {
  const n = lerNotificacoes();
  if (!n) return;
  $("n-alertas").checked = n.alertas; $("n-chuva").checked = n.chuva; $("n-manha").checked = n.manha;
  // umidade e mudança brusca só existem do APK 1.4.0 em diante
  for (const id of ["n-umidade", "n-mudanca"]) $(id).closest(".opcao").hidden = !("umidade" in n);
  if ("umidade" in n) { $("n-umidade").checked = n.umidade; $("n-mudanca").checked = n.mudanca; }
  $("n-hora").value = n.hora || "07:00";
  $("n-hora-caixa").hidden = !n.manha;
  const algum = n.alertas || n.chuva || n.manha;
  $("n-aviso").innerHTML = algum && !n.permitido
    ? `As notificações do Nimbus estão bloqueadas no celular. <button type="button" id="n-permitir" class="link">Permitir</button>`
    : `As notificações seguem a cidade aberta agora${cidade ? `: <strong>${esc(cidade.nome)}</strong>` : ""}.`;
}
function salvarNotificacoes() {
  const n = { alertas: $("n-alertas").checked, chuva: $("n-chuva").checked, manha: $("n-manha").checked, hora: $("n-hora").value || "07:00",
    umidade: $("n-umidade").checked, mudanca: $("n-mudanca").checked };
  try { window.Android.configurarNotificacoes(JSON.stringify(n)); } catch { /* APK antigo */ }
  mostrarEstadoNotificacoes();
}
// O APK avisa quando o usuário responde ao pedido de permissão.
window.aoMudarPermissaoNotificacoes = () => mostrarEstadoNotificacoes();

// ---------- funcionar sem internet ----------
function registrarModoOffline() {
  if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
  navigator.serviceWorker.register("sw.js").catch(() => { /* sem service worker: segue normal */ });
}

function ligarExtras() {
  $("agora").addEventListener("click", (e) => { if (e.target.closest("#btn-compartilhar")) compartilhar(); });
  $("cidades").addEventListener("click", (e) => {
    const b = e.target.closest(".cidade-linha");
    const f = b && favoritas().find((x) => x.id === Number(b.dataset.id));
    if (f) { window.scrollTo(0, 0); carregar(f); }
  });
  if (window.Android?.lerNotificacoes) {
    $("btn-notif").hidden = false;
    $("btn-notif").addEventListener("click", () => { mostrarEstadoNotificacoes(); $("dlg-notif").showModal(); });
    for (const id of ["n-alertas", "n-chuva", "n-manha", "n-hora", "n-umidade", "n-mudanca"]) $(id).addEventListener("change", salvarNotificacoes);
    $("n-teste").addEventListener("click", () => { try { window.Android.notificacaoTeste(); } catch { /* APK antigo */ } });
    $("n-aviso").addEventListener("click", (e) => { if (e.target.id === "n-permitir") window.Android.pedirPermissaoNotificacoes(); });
  }
  registrarModoOffline();
}

ligarExtras();
