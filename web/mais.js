// Nimbus v0.12.0: conforto térmico, umidade baixa, comparação com ontem, visibilidade e teto de nuvens,
// aviso de mudança brusca, histórico do mês (com anos anteriores) e personalizar a tela "Hoje".
// Dados: Open-Meteo (previsão por hora e reanálise ERA5 para o histórico), aprovados pelo usuário.
// Usa as funções globais do app.js e do extras.js ($, esc, ler, gravar, cidade, coordenadas, horasDoDia, indiceAgora...).
"use strict";

const ARQUIVO_OM = "https://archive-api.open-meteo.com/v1/archive";
const CHAVE_MES = "pdt:mes:";          // + código IBGE: {chave, dados, quando}
const CHAVE_CARDS = "pdt:cards-dia";   // [{id, visivel}] na ordem escolhida
const ANOS_HISTORICO = 10;
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const num = (x, d = 0) => x.toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: false });
const graus = (x) => `${num(x, Number.isInteger(Math.round(x * 10) / 10) ? 0 : 1)}°`;

// ---------- ponto de entrada (chamado pelo extras.js) ----------
async function carregarMais(c, dados) {
  aplicarOrdemDosCards();
  let r = null;
  try { r = await horasDoDia(c); } catch { /* sem dado: os cards somem */ }
  if (cidade?.id !== c.id) return;
  const h = r?.hourly || {}, d = r?.daily || {};
  const { i } = r ? indiceAgora(h) : { i: -1 };
  renderizarConforto(h, d, i);
  renderizarVisibilidade(h, i);
  renderizarDestaques(h, d, i, dados);
  carregarMes(c);
}

function limparMais() {
  for (const id of ["destaques", "conforto", "visibilidade", "mes"]) $(id).innerHTML = "";
}

// ---------- conforto térmico (ponto de orvalho) ----------
// O ponto de orvalho diz quanta água há no ar; é ele que dá a sensação de "abafado", não a umidade relativa.
const NIVEIS_ORVALHO = [
  [10, "Ar seco", "#9ad0ff", "O ar está seco: a pele e os olhos ressecam mais rápido."],
  [15, "Confortável", "#a6d672", "Ar agradável, sem sensação de abafado."],
  [18, "Começa a abafar", "#d8e06a", "Dá para sentir alguma umidade no ar, principalmente no sol."],
  [21, "Abafado", "#ffbf69", "Tempo pesado: o suor demora a secar e o calor incomoda mais."],
  [24, "Muito abafado", "#ff8a5c", "Bastante desconfortável: evite esforço físico nas horas mais quentes."],
  [Infinity, "Opressivo", "#e0607e", "Ar carregado de umidade: o corpo tem dificuldade para se resfriar."],
];
const NIVEIS_UMIDADE = [   // classificação usada pela Defesa Civil e pelo INMET para umidade baixa
  [11, "Emergência", "#e0607e", "Umidade abaixo de 12%: evite atividades ao ar livre, beba muita água e umidifique os ambientes."],
  [20, "Alerta", "#ff8a5c", "Umidade entre 12% e 20%: evite exercícios entre 10h e 16h, beba água e use soro nos olhos e no nariz."],
  [30, "Atenção", "#ffbf69", "Umidade entre 21% e 30%: beba bastante água e evite exercícios nas horas mais secas da tarde."],
];

function renderizarConforto(h, d, i) {
  const el = $("conforto");
  const td = h.dew_point_2m || [], ur = h.relative_humidity_2m || [];
  if (i < 0 || td[i] == null) { el.innerHTML = ""; return; }
  const [, nome, cor, dica] = NIVEIS_ORVALHO.find(([lim]) => td[i] < lim);
  // posição no trilho de 5° a 28°
  const pos = Math.max(0, Math.min(100, (td[i] - 5) / 23 * 100));
  const hoje = (h.time || []).map((t, k) => (t.slice(0, 10) === h.time[i].slice(0, 10) ? k : -1)).filter((k) => k >= 0);
  const kMax = hoje.reduce((m, k) => (td[k] > td[m] ? k : m), hoje[0]);
  const kSeco = hoje.reduce((m, k) => (ur[k] < ur[m] ? k : m), hoje[0]);
  const urMin = d.relative_humidity_2m_min?.[1] ?? ur[kSeco];
  const seca = NIVEIS_UMIDADE.find(([lim]) => urMin <= lim);
  el.innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Conforto térmico</span><span class="sutil">agora</span></div>
      <div class="nivel-num"><strong>${graus(td[i])}</strong><span class="nivel-nome"><i style="background:${cor}"></i>${nome}</span></div>
      <small class="sutil">ponto de orvalho · umidade do ar ${ur[i]}%</small>
      <div class="orvalho-trilho" aria-hidden="true"><i style="left:${pos}%"></i></div>
      <div class="orvalho-rotulos" aria-hidden="true"><span>seco</span><span>confortável</span><span>abafado</span><span>opressivo</span></div>
      <p class="pres-frase">${dica}</p>
      <p class="pres-prox">O mais abafado hoje: orvalho de ${graus(td[kMax])} por volta das ${h.time[kMax].slice(11, 13)}h.
        Umidade mais baixa: ${urMin}% por volta das ${h.time[kSeco].slice(11, 13)}h.</p>
      ${seca ? `<p class="umidade-alerta" style="--cor:${seca[2]}"><strong>Umidade baixa · ${seca[1]}.</strong> ${seca[3]}</p>` : ""}
      <details class="pres-ajuda"><summary>O que é ponto de orvalho</summary>
        <p>É a temperatura em que o ar ficaria saturado e começaria a formar orvalho. Quanto mais alto, mais vapor de água há no ar e mais abafado parece, mesmo com a mesma temperatura.</p>
        <p>Abaixo de 10° o ar é seco; de 10° a 15° é confortável; acima de 18° começa a abafar; acima de 24° fica opressivo.</p>
      </details>
      <div class="fonte">modelo numérico via <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a></div>
    </div>`;
}

// ---------- visibilidade e teto de nuvens ----------
const NIVEIS_VIS = [[1, "Neblina", "#e0607e"], [4, "Reduzida", "#ffbf69"], [10, "Boa", "#d8e06a"], [Infinity, "Ótima", "#a6d672"]];
// Altura da base das nuvens: cerca de 125 m para cada grau de diferença entre temperatura e ponto de orvalho.
function teto(h, k) {
  const baixa = h.cloud_cover_low?.[k] ?? 0, t = h.temperature_2m?.[k], td = h.dew_point_2m?.[k];
  if (baixa < 25 || t == null || td == null) return null;
  return Math.max(0, Math.round((t - td) * 125 / 50) * 50);
}
const textoTeto = (m) => (m == null ? "sem nuvens baixas" : m < 100 ? "nuvens no chão" : `nuvens a ${num(m)} m`);

function renderizarVisibilidade(h, i) {
  const el = $("visibilidade");
  const vis = h.visibility || [];
  if (i < 0 || vis[i] == null) { el.innerHTML = ""; return; }
  const km = (m) => m / 1000;
  const fmtKm = (m) => (km(m) >= 10 ? `${num(Math.min(km(m), 50))} km` : `${num(km(m), km(m) < 1 ? 1 : 0)} km`);
  const [, nome, cor] = NIVEIS_VIS.find(([lim]) => km(vis[i]) < lim);
  const prox = [...Array(13).keys()].map((n) => i + n).filter((k) => vis[k] != null);
  const kMin = prox.reduce((m, k) => (vis[k] < vis[m] ? k : m), prox[0]);
  const colunas = [3, 6, 9, 12].map((n) => i + n).filter((k) => vis[k] != null);
  const tetoAgora = teto(h, i);
  const aviso = km(vis[kMin]) < 1 ? `Neblina prevista por volta das ${h.time[kMin].slice(11, 13)}h (visibilidade de ${fmtKm(vis[kMin])}): cuidado na estrada.`
    : km(vis[kMin]) < 4 ? `A visibilidade deve cair para ${fmtKm(vis[kMin])} por volta das ${h.time[kMin].slice(11, 13)}h.`
    : "Sem neblina prevista nas próximas 12 horas.";
  el.innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">Visibilidade e nuvens baixas</span><span class="sutil">agora</span></div>
      <div class="dupla-linha">
        <div><div class="nivel-num"><strong>${fmtKm(vis[i])}</strong><span class="nivel-nome"><i style="background:${cor}"></i>${nome}</span></div>
          <small class="sutil">visibilidade</small></div>
        <div><div class="nivel-num"><strong>${tetoAgora == null ? "–" : tetoAgora < 100 ? "0" : num(tetoAgora)}</strong>${tetoAgora == null ? "" : '<span class="pres-un">m</span>'}</div>
          <small class="sutil">${tetoAgora == null ? "sem nuvens baixas" : "altura da base das nuvens"}</small></div>
      </div>
      <p class="pres-frase">${aviso}</p>
      <div class="vis-horas" role="table" aria-label="Visibilidade e nuvens baixas nas próximas horas">
        ${colunas.map((k) => `<div class="vis-h" role="row"><span>${h.time[k].slice(11, 13)}h</span><strong>${fmtKm(vis[k])}</strong><small>${textoTeto(teto(h, k))}</small></div>`).join("")}
      </div>
      <div class="fonte">estimativa de modelo numérico via <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> · base das nuvens calculada pela diferença entre temperatura e orvalho</div>
    </div>`;
}

// ---------- destaques na tela principal: ontem x hoje, umidade baixa e mudança brusca ----------
function renderizarDestaques(h, d, i, dados) {
  const el = $("destaques");
  const mx = d.temperature_2m_max || [], mn = d.temperature_2m_min || [], ur = d.relative_humidity_2m_min || [];
  const linhas = [];

  // mudança brusca: hoje x amanhã e x depois de amanhã, mais a pressão caindo rápido
  const mud = mudancaBrusca(d, h, i);
  if (mud) linhas.push(`<a class="destaque forte" href="#dia" style="--cor:${mud.cor}">${icone("alerta")}<span><strong>${mud.titulo}</strong> ${mud.texto}</span></a>`);

  // umidade baixa hoje ou amanhã
  const urHoje = ur[1], urAmanha = ur[2];
  const piorDia = urHoje != null && urHoje <= 30 ? ["hoje", urHoje] : urAmanha != null && urAmanha <= 30 ? ["amanhã", urAmanha] : null;
  if (piorDia) {
    const [, nome, cor] = NIVEIS_UMIDADE.find(([lim]) => piorDia[1] <= lim);
    linhas.push(`<a class="destaque forte" href="#dia" style="--cor:${cor}">${icone("gota")}<span><strong>Umidade baixa ${piorDia[0]} (${nome}).</strong> Deve chegar a ${piorDia[1]}% à tarde. Beba bastante água.</span></a>`);
  }

  // comparação com ontem (máxima e mínima)
  if (mx[0] != null && mx[1] != null) {
    const r = Math.round, dMax = r(mx[1]) - r(mx[0]), dMin = r(mn[1] ?? mn[0]) - r(mn[0]);
    const valores = `máxima de ${r(mx[1])}° (ontem ${r(mx[0])}°) e mínima de ${r(mn[1])}° (ontem ${r(mn[0])}°)`;
    let txt;
    if (dMax !== 0) txt = `Hoje está <strong>${Math.abs(dMax)}° ${dMax > 0 ? "mais quente" : "mais frio"}</strong> que ontem: ${valores}.`;
    else if (dMin !== 0) txt = `Hoje a madrugada foi <strong>${Math.abs(dMin)}° ${dMin > 0 ? "mais quente" : "mais fria"}</strong> que ontem: ${valores}.`;
    else txt = `Hoje está <strong>parecido com ontem</strong>: ${valores}.`;
    linhas.push(`<p class="destaque"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z"/></svg><span>${txt}</span></p>`);
  }
  el.innerHTML = linhas.length ? `<div class="destaques">${linhas.join("")}</div>` : "";
}

// Mudança brusca: diferença de 8° ou mais na máxima ou na mínima entre hoje e os 2 próximos dias,
// ou pressão caindo mais de 5 hPa em 12 h. Mesma regra das notificações do APK.
function mudancaBrusca(d, h, i) {
  const mx = d.temperature_2m_max || [], mn = d.temperature_2m_min || [], nomes = ["", "hoje", "amanhã", "depois de amanhã"];
  for (const k of [2, 3]) {
    if (mx[1] == null || mx[k] == null) continue;
    const dMax = mx[k] - mx[1], dMin = (mn[k] ?? 0) - (mn[1] ?? 0);
    if (dMax <= -8 || dMin <= -8) return { cor: "#4d9fef", titulo: `Frio chegando ${nomes[k]}.`,
      texto: `A máxima cai de ${graus(mx[1])} para ${graus(mx[k])} e a mínima vai a ${graus(mn[k])}. Separe um agasalho.` };
    if (dMax >= 8) return { cor: "#ff7a45", titulo: `Calor forte ${nomes[k]}.`,
      texto: `A máxima sobe de ${graus(mx[1])} para ${graus(mx[k])}. Beba água e evite o sol do meio-dia.` };
  }
  const p = h.pressure_msl || [];
  if (i >= 12 && p[i] != null && p[i - 12] != null && p[i] - p[i - 12] <= -5)
    return { cor: "#ffbf69", titulo: "Tempo deve virar.", texto: `A pressão caiu ${num(p[i - 12] - p[i], 1)} hPa em 12 horas: sinal de frente fria ou temporal nas próximas horas.` };
  return null;
}

// ---------- histórico do mês, comparado com o mesmo período dos anos anteriores ----------
async function carregarMes(c) {
  const el = $("mes");
  const hoje = new Date(Date.now() - 3 * 3600000);              // data de Brasília (UTC-3)
  let ano = hoje.getUTCFullYear(), mes = hoje.getUTCMonth(), ate = hoje.getUTCDate() - 1;   // dias completos: até ontem
  if (ate < 1) {                                                   // dia 1: mostra o mês anterior inteiro
    mes -= 1; if (mes < 0) { mes = 11; ano -= 1; }
    ate = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
  }
  const chave = `${ano}-${mes}-${ate}`;
  const salvo = ler(CHAVE_MES + c.id, null);
  let dados = salvo?.chave === chave && Date.now() - salvo.quando < 12 * 3600000 ? salvo.dados : null;
  if (!dados) {
    if (salvo?.dados) renderizarMes(salvo.dados);    // mostra o anterior enquanto baixa
    try {
      const { lat, lon } = await coordenadas(c);
      const ini = `${ano - ANOS_HISTORICO}-${String(mes + 1).padStart(2, "0")}-01`;
      const fim = `${ano}-${String(mes + 1).padStart(2, "0")}-${String(ate).padStart(2, "0")}`;
      const r = await baixarJSON(`${ARQUIVO_OM}?latitude=${lat}&longitude=${lon}&start_date=${ini}&end_date=${fim}`
        + "&daily=precipitation_sum,temperature_2m_max,temperature_2m_min&timezone=America%2FSao_Paulo");
      dados = resumirMes(r.daily || {}, ano, mes, ate);
      gravar(CHAVE_MES + c.id, { chave, dados, quando: Date.now() });
    } catch { if (!salvo?.dados) el.innerHTML = ""; return; }
  }
  if (cidade?.id !== c.id) return;
  renderizarMes(dados);
}

function resumirMes(d, ano, mes, ate) {
  const anos = [];
  for (let a = ano - ANOS_HISTORICO; a <= ano; a++) {
    const prefixo = `${a}-${String(mes + 1).padStart(2, "0")}-`;
    const periodo = { chuva: 0, dias: 0, dChuva: 0, max: 0, min: 0, nT: 0, mesTodo: 0, nMes: 0 };
    (d.time || []).forEach((t, k) => {
      if (!t.startsWith(prefixo)) return;
      const dia = Number(t.slice(8, 10)), mm = d.precipitation_sum[k];
      if (mm != null) { periodo.mesTodo += mm; periodo.nMes++; }
      if (dia > ate) return;
      if (mm != null) { periodo.chuva += mm; periodo.dias++; if (mm >= 1) periodo.dChuva++; }
      if (d.temperature_2m_max[k] != null && d.temperature_2m_min[k] != null) {
        periodo.max += d.temperature_2m_max[k]; periodo.min += d.temperature_2m_min[k]; periodo.nT++;
      }
    });
    if (!periodo.dias) continue;
    anos.push({ ano: a, chuva: periodo.chuva, dChuva: periodo.dChuva, dias: periodo.dias,
      max: periodo.nT ? periodo.max / periodo.nT : null, min: periodo.nT ? periodo.min / periodo.nT : null,
      mesTodo: periodo.nMes >= 28 ? periodo.mesTodo : null });
  }
  return { ano, mes, ate, anos };
}

function renderizarMes(m) {
  const el = $("mes");
  const atual = m.anos.find((a) => a.ano === m.ano), antes = m.anos.filter((a) => a.ano !== m.ano);
  if (!atual || antes.length < 3) { el.innerHTML = ""; return; }
  const media = (k) => { const v = antes.map((a) => a[k]).filter((x) => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const mChuva = media("chuva"), mDias = media("dChuva"), mMax = media("max"), mMin = media("min"), mMes = media("mesTodo");
  const nomeMes = MESES[m.mes], primeiro = antes[0].ano, ultimo = antes.at(-1).ano;
  const pct = mChuva > 0.5 ? Math.round((atual.chuva / mChuva - 1) * 100) : null;
  const fraseChuva = pct == null ? `A média do período é de quase nenhuma chuva.`
    : Math.abs(pct) < 10 ? `Dentro da média de ${primeiro} a ${ultimo} (${num(mChuva)} mm).`
    : `${Math.abs(pct)}% ${pct > 0 ? "acima" : "abaixo"} da média de ${primeiro} a ${ultimo} (${num(mChuva)} mm).`;
  const difT = (v, ref) => (v == null || ref == null ? "" : Math.abs(v - ref) < 0.3 ? "na média"
    : `${num(Math.abs(v - ref), 1)}° ${v > ref ? "acima" : "abaixo"} da média`);
  const posicao = [...m.anos].sort((a, b) => b.chuva - a.chuva).findIndex((a) => a.ano === m.ano) + 1;

  // barras: chuva no mesmo período de cada ano; a do ano atual em destaque
  const W = 320, H = 120, topo = 16, base = 22, n = m.anos.length, larg = W / n;
  const maxV = Math.max(...m.anos.map((a) => a.chuva), mChuva || 0, 1);
  const Y = (v) => topo + (1 - v / maxV) * (H - topo - base);
  const barras = m.anos.map((a, k) => {
    const x = k * larg + larg * 0.18, w = larg * 0.64, y = Y(a.chuva), alt = Math.max(2, H - base - y);
    const eh = a.ano === m.ano;
    return `<g class="mes-barra${eh ? " atual" : ""}" tabindex="0" data-ano="${a.ano}" data-mm="${num(a.chuva)}" data-dias="${a.dChuva}">
      <rect x="${x - larg * 0.18}" y="0" width="${larg}" height="${H}" class="mes-alvo"/>
      <path d="M${x} ${H - base}V${y + Math.min(4, alt)}a4 4 0 0 1 4 -4h${w - 8}a4 4 0 0 1 4 4V${H - base}z" class="mes-coluna"/>
      ${eh ? `<text x="${x + w / 2}" y="${y - 5}" class="mes-valor">${num(a.chuva)}</text>` : ""}
      <text x="${x + w / 2}" y="${H - 6}" class="mes-ano">${eh ? a.ano : `'${String(a.ano).slice(2)}`}</text></g>`;
  }).join("");
  const linhaMedia = mChuva != null ? `<path d="M0 ${Y(mChuva)}H${W}" class="mes-media"/>` : "";

  el.innerHTML = `
    <div class="cartao">
      <div class="cabeca"><span class="titulo-cartao">${nomeMes[0].toUpperCase() + nomeMes.slice(1)} até agora</span>
        <span class="sutil">1 a ${m.ate} de ${nomeMes}</span></div>
      <div class="mes-numeros">
        <div><div class="nivel-num"><strong>${num(atual.chuva)}</strong><span class="pres-un">mm</span></div><small class="sutil">de chuva</small></div>
        <div><div class="nivel-num"><strong>${atual.dChuva}</strong></div><small class="sutil">dias com chuva${mDias != null ? ` (média ${num(mDias)})` : ""}</small></div>
      </div>
      <p class="pres-frase"><strong>${fraseChuva}</strong> ${posicao === 1 ? `É o período mais chuvoso dos últimos ${n} anos.` : posicao === n ? `É o período mais seco dos últimos ${n} anos.` : ""}</p>
      <svg class="mes-graf" viewBox="0 0 ${W} ${H}" role="img" aria-label="Chuva de 1 a ${m.ate} de ${nomeMes} em cada ano: ${m.anos.map((a) => `${a.ano}, ${num(a.chuva)} milímetros`).join("; ")}">${linhaMedia}${barras}</svg>
      <p class="mes-toque" aria-live="polite">${mChuva != null ? `Linha tracejada: média de ${num(mChuva)} mm. ` : ""}Toque numa barra para ver o ano.</p>
      <div class="mes-temps">
        <p><span>Máximas</span><strong>${atual.max != null ? graus(atual.max) : "–"}</strong><small>${difT(atual.max, mMax)}</small></p>
        <p><span>Mínimas</span><strong>${atual.min != null ? graus(atual.min) : "–"}</strong><small>${difT(atual.min, mMin)}</small></p>
      </div>
      ${mMes != null ? `<p class="pres-prox">O mês de ${nomeMes} inteiro costuma ter ${num(mMes)} mm de chuva.</p>` : ""}
      <div class="fonte">reanálise ERA5 via <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> · estimativa de modelo, não medição de estação</div>
    </div>`;
}

// ---------- personalizar a tela "Hoje" (ordem e cards visíveis) ----------
// A ordem original é a do HTML, lida uma vez antes de qualquer troca.
const CARDS_ORIGINAIS = [...document.querySelectorAll("#tela-dia > section")].map((s) => ({ id: s.id, nome: s.getAttribute("aria-label") }));
const cardsDoDia = () => CARDS_ORIGINAIS;
function ordemSalva() {
  const todos = cardsDoDia(), salvo = ler(CHAVE_CARDS, []);
  const lista = salvo.filter((x) => todos.some((t) => t.id === x.id));
  for (const t of todos) if (!lista.some((x) => x.id === t.id)) {   // card novo entra na posição original
    const antes = todos.slice(0, todos.indexOf(t)).map((x) => x.id);
    const pos = lista.reduce((p, x, k) => (antes.includes(x.id) ? k + 1 : p), 0);
    lista.splice(pos, 0, { id: t.id, visivel: true });
  }
  return lista;
}
function aplicarOrdemDosCards() {
  const tela = $("tela-dia"), fim = $("dia-personalizar");
  for (const { id, visivel } of ordemSalva()) {
    const s = $(id);
    tela.insertBefore(s, fim);
    s.classList.toggle("oculto-usuario", !visivel);
  }
}
function abrirPersonalizar() {
  const nomes = Object.fromEntries(cardsDoDia().map((c) => [c.id, c.nome]));
  const desenhar = (lista) => {
    $("cards-lista").innerHTML = lista.map((x, k) => `
      <li data-id="${x.id}">
        <label class="opcao"><span>${esc(nomes[x.id])}</span><input type="checkbox" class="chave" ${x.visivel ? "checked" : ""} aria-label="Mostrar ${esc(nomes[x.id])}"></label>
        <button type="button" class="icone mover" data-dir="-1" ${k === 0 ? "disabled" : ""} aria-label="Subir ${esc(nomes[x.id])}"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg></button>
        <button type="button" class="icone mover" data-dir="1" ${k === lista.length - 1 ? "disabled" : ""} aria-label="Descer ${esc(nomes[x.id])}"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
      </li>`).join("");
  };
  let lista = ordemSalva();
  desenhar(lista);
  const salvar = () => { gravar(CHAVE_CARDS, lista); aplicarOrdemDosCards(); };
  $("cards-lista").onclick = (e) => {
    const b = e.target.closest(".mover"); if (!b) return;
    const id = b.closest("li").dataset.id, k = lista.findIndex((x) => x.id === id), j = k + Number(b.dataset.dir);
    [lista[k], lista[j]] = [lista[j], lista[k]];
    salvar(); desenhar(lista);
    $("cards-lista").querySelector(`li[data-id="${id}"] .mover[data-dir="${b.dataset.dir}"]:not([disabled])`)?.focus();
  };
  $("cards-lista").onchange = (e) => {
    const id = e.target.closest("li").dataset.id;
    lista.find((x) => x.id === id).visivel = e.target.checked;
    salvar();
  };
  $("cards-padrao").onclick = () => { localStorage.removeItem(CHAVE_CARDS); lista = ordemSalva(); salvar(); desenhar(lista); };
  $("dlg-cards").showModal();
}

function ligarMais() {
  $("btn-personalizar").addEventListener("click", abrirPersonalizar);
  // toque numa barra do histórico mostra o valor daquele ano
  $("mes").addEventListener("click", (e) => mostrarAnoDoMes(e.target.closest(".mes-barra")));
  $("mes").addEventListener("focusin", (e) => mostrarAnoDoMes(e.target.closest(".mes-barra")));
  aplicarOrdemDosCards();
}
function mostrarAnoDoMes(g) {
  if (!g) return;
  document.querySelectorAll(".mes-barra.marcada").forEach((x) => x.classList.remove("marcada"));
  g.classList.add("marcada");
  $("mes").querySelector(".mes-toque").innerHTML = `<strong>${g.dataset.ano}</strong>: ${g.dataset.mm} mm em ${g.dataset.dias} dias com chuva`;
}

ligarMais();
