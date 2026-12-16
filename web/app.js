"use strict";

const VERSAO = "0.3.0";
const INMET = "https://apiprevmet3.inmet.gov.br";
const NOMINATIM = "https://nominatim.openstreetmap.org/reverse";
// Chuva em mm por hora: o INMET não publica esse dado por município, então vem do Open-Meteo.
const OPEN_METEO = "https://api.open-meteo.com/v1/forecast";
const GEOCODIFICAR = "https://geocoding-api.open-meteo.com/v1/search";
const CHAVE_COORD = "pdt:coord:"; // + código IBGE
const ESTADOS = { AC: "Acre", AL: "Alagoas", AP: "Amapá", AM: "Amazonas", BA: "Bahia", CE: "Ceará", DF: "Distrito Federal",
  ES: "Espírito Santo", GO: "Goiás", MA: "Maranhão", MT: "Mato Grosso", MS: "Mato Grosso do Sul", MG: "Minas Gerais",
  PA: "Pará", PB: "Paraíba", PR: "Paraná", PE: "Pernambuco", PI: "Piauí", RJ: "Rio de Janeiro", RN: "Rio Grande do Norte",
  RS: "Rio Grande do Sul", RO: "Rondônia", RR: "Roraima", SC: "Santa Catarina", SP: "São Paulo", SE: "Sergipe", TO: "Tocantins" };
const CHAVE_CIDADE = "pdt:cidade";
const CHAVE_FAVORITAS = "pdt:favoritas";
const CHAVE_CACHE = "pdt:cache:"; // + código IBGE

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
async function baixarJSON(url) {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function carregarMunicipios() {
  municipios = await baixarJSON("data/municipios.json");
}

async function carregar(c) {
  cidade = c;
  gravar(CHAVE_CIDADE, c);
  $("nome-cidade").textContent = `${c.nome} - ${c.uf}`;
  atualizarFavoritas();
  status("Atualizando…");

  const [prev, avisos, chuva] = await Promise.allSettled([
    baixarJSON(`${INMET}/previsao/${c.id}`),
    baixarJSON(`${INMET}/avisos/ativos`),
    chuvaPorHora(c),
  ]);

  const cache = ler(CHAVE_CACHE + c.id, null);
  const dados = {
    previsao: prev.status === "fulfilled" ? prev.value[c.id] : cache?.previsao,
    avisos: avisos.status === "fulfilled" ? avisosDaCidade(avisos.value, c.id) : cache?.avisos,
    chuva: chuva.status === "fulfilled" ? chuva.value : cache?.chuva,
    quando: (prev.status === "fulfilled" && avisos.status === "fulfilled") ? Date.now() : cache?.quando,
  };
  const falhou = prev.status === "rejected" || avisos.status === "rejected";

  if (!falhou) gravar(CHAVE_CACHE + c.id, dados);
  else if (chuva.status === "fulfilled" && cache) gravar(CHAVE_CACHE + c.id, { ...cache, chuva: dados.chuva });

  if (!dados.previsao) {
    status("Sem conexão com o INMET e sem dados salvos para esta cidade.", true);
    $("hoje").innerHTML = $("chuva").innerHTML = $("dias").innerHTML = $("avisos").innerHTML = "";
    return;
  }
  renderizarAvisos(dados.avisos || []);
  renderizarPrevisao(dados.previsao);
  renderizarChuva(dados.chuva);
  $("atualizado").textContent = dados.quando ? `atualizado ${new Date(dados.quando).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}` : "";
  status(falhou ? "Sem conexão: mostrando os últimos dados salvos." : "", falhou);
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
  // Prefere a sede do município (PPLA/PPLA2/PPLC) a bairros ou povoados de mesmo nome.
  const sede = (x) => /^PPL(C|A\d?)$/.test(x.feature_code || "") ? 0 : 1;
  const achado = doEstado.filter((x) => semAcento(x.name) === semAcento(c.nome)).sort((a, b) => sede(a) - sede(b))[0];
  if (!achado) throw new Error("município sem coordenadas");
  const coord = { lat: achado.latitude, lon: achado.longitude };
  gravar(CHAVE_COORD + c.id, coord);
  return coord;
}

// 24 valores de chuva (mm na hora que termina em cada horário) e chance de chuva, para hoje.
async function chuvaPorHora(c) {
  const { lat, lon } = await coordenadas(c);
  const url = `${OPEN_METEO}?latitude=${lat}&longitude=${lon}&hourly=precipitation,precipitation_probability&timezone=America%2FSao_Paulo&forecast_days=1`;
  const r = await baixarJSON(url);
  const h = r.hourly || {};
  return {
    dia: (h.time?.[0] || "").slice(0, 10),
    mm: (h.precipitation || []).map((v) => v ?? 0),
    chance: (h.precipitation_probability || []).map((v) => v ?? null),
  };
}

const mmBR = (v) => v.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function renderizarChuva(ch) {
  const el = $("chuva");
  if (!ch || !ch.mm?.length) { el.innerHTML = ""; return; }
  const total = ch.mm.reduce((a, b) => a + b, 0);
  const n = ch.mm.length;
  // geometria do gráfico (unidades do viewBox; a largura acompanha o cartão)
  const L = 320, A = 150, esq = 36, dir = 8, cima = 10, baixo = 22;
  const w = L - esq - dir, hgt = A - cima - baixo;
  const pico = Math.max(...ch.mm);
  const passo = pico <= 1 ? 0.25 : pico <= 2 ? 0.5 : pico <= 5 ? 1 : pico <= 10 ? 2 : 5;
  const topo = Math.max(1, Math.ceil(pico / passo) * passo);
  const x = (i) => esq + (i / (n - 1)) * w;
  const y = (v) => cima + hgt - (v / topo) * hgt;
  const pontos = ch.mm.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  const linha = "M" + pontos.join(" L");
  const area = `${linha} L${x(n - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`;
  const marcas = [];
  for (let v = 0; v <= topo + 1e-9; v += passo) marcas.push(v);
  const grade = marcas.map((v) => `<line class="grade" x1="${esq}" x2="${L - dir}" y1="${y(v)}" y2="${y(v)}"/>
    <text class="eixo" x="${esq - 5}" y="${y(v) + 3.5}" text-anchor="end">${v.toLocaleString("pt-BR")}${v === topo ? " mm" : ""}</text>`).join("");
  const horas = [0, 3, 6, 9, 12, 15, 18, 21].filter((hh) => hh < n).map((hh) =>
    `<text class="eixo" x="${x(hh)}" y="${A - 6}" text-anchor="middle">${hh}h</text>`).join("");
  // linha de "agora" só quando o gráfico é do dia de hoje
  const hojeISO = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  const agoraH = Number(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" }))
    + new Date().getMinutes() / 60;
  const agora = ch.dia === hojeISO ? `<line class="agora" x1="${x(agoraH)}" x2="${x(agoraH)}" y1="${cima}" y2="${y(0)}"/>
    <text class="eixo agora-rotulo" x="${x(agoraH) + 3}" y="${cima + 8}">agora</text>` : "";
  const resumo = total < 0.05 ? "Sem chuva prevista hoje." : `Total previsto hoje: <strong>${mmBR(total)} mm</strong>`;
  const linhasTabela = ch.mm.map((v, i) => `<tr><td>${i === 0 ? "até 0h" : `${i - 1}h–${i}h`}</td><td>${mmBR(v)} mm</td><td>${ch.chance[i] ?? "–"}%</td></tr>`).join("");

  el.innerHTML = `
    <h2>Chuva por horário</h2>
    <div class="cartao grafico-chuva">
      <div class="chuva-resumo">${resumo}</div>
      <div class="area-grafico">
        <svg viewBox="0 0 ${L} ${A}" role="img" aria-label="Gráfico de chuva prevista em milímetros por hora. ${total < 0.05 ? "Sem chuva prevista." : `Total ${mmBR(total)} mm, pico de ${mmBR(pico)} mm.`}">
          <defs><linearGradient id="grad-chuva" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4f8dff" stop-opacity=".32"/><stop offset="1" stop-color="#4f8dff" stop-opacity="0"/></linearGradient></defs>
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

  // toque/passar o dedo: mira + dica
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

// ---------- telas ----------
function renderizarAvisos(lista) {
  const el = $("avisos");
  if (!lista.length) {
    el.innerHTML = `<div class="cartao sem-avisos">✅ Nenhum aviso do INMET para esta cidade.</div>`;
    return;
  }
  el.innerHTML = `<h2>Avisos (${lista.length})</h2>` + lista.map((a) => {
    const instr = String(a.instrucoes || "").split(",").map((s) => s.trim()).filter(Boolean);
    return `
    <details class="cartao aviso" style="--cor:${esc(a.cor)}">
      <summary>
        ${a.icone ? `<img src="${esc(a.icone)}" alt="">` : ""}
        <div>
          <div class="titulo">${esc(a.descricao)} · ${esc(a.severidade)}</div>
          <div class="sub">${quando(a.inicio)} até ${quando(a.fim)}</div>
        </div>
      </summary>
      <div class="corpo">
        <strong>Riscos:</strong> ${esc(a.riscos)}
        ${instr.length ? `<br><strong>O que fazer:</strong><ul>${instr.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}
      </div>
    </details>`;
  }).join("");
}

const NOMES_PERIODO = { manha: "Manhã", tarde: "Tarde", noite: "Noite" };

function renderizarPrevisao(prev) {
  const datas = Object.keys(prev).sort((a, b) => dataBR(a) - dataBR(b));
  const [primeira, ...resto] = datas;
  const hoje = prev[primeira];
  const base = hoje.manha || hoje.tarde || hoje.noite || hoje;

  const periodos = ["manha", "tarde", "noite"].filter((p) => hoje[p]);
  $("hoje").innerHTML = `
    <h2>${esc(base.dia_semana || "Hoje")}, ${esc(primeira)}</h2>
    <div class="cartao">
      ${periodos.length ? `<div class="periodos">${periodos.map((p) => {
        const x = hoje[p];
        return `<div class="periodo">
          <div class="nome">${NOMES_PERIODO[p]}</div>
          <img src="${esc(x.icone)}" alt="">
          <div class="temp">${x.temp_max}° <span style="opacity:.6">${x.temp_min}°</span></div>
          <div class="resumo">${esc(x.resumo)}</div>
        </div>`;
      }).join("")}</div>` : `<div>${esc(base.resumo)}</div>`}
      <div class="extras">
        <span>💧 Umidade ${base.umidade_min}–${base.umidade_max}%</span>
        <span>🌬️ Vento ${esc(base.int_vento)} (${esc(base.dir_vento)})</span>
        ${base.nascer ? `<span>🌅 ${esc(base.nascer)}</span><span>🌇 ${esc(base.ocaso)}</span>` : ""}
      </div>
    </div>`;

  $("dias").innerHTML = `<h2>Próximos dias</h2>` + resto.map((data) => {
    const d = prev[data];
    const ps = ["manha", "tarde", "noite"].map((p) => d[p]).filter(Boolean);
    const ref = d.tarde || d;
    const max = ps.length ? Math.max(...ps.map((p) => p.temp_max)) : d.temp_max;
    const min = ps.length ? Math.min(...ps.map((p) => p.temp_min)) : d.temp_min;
    return `<div class="cartao dia">
      <div class="data">${esc((ref.dia_semana || "").split("-")[0])}<small>${esc(data.slice(0, 5))}</small></div>
      <img src="${esc(ref.icone)}" alt="">
      <div class="resumo">${esc(ref.resumo)}</div>
      <div class="temps"><span class="max">${max}°</span><span class="min">${min}°</span></div>
    </div>`;
  }).join("");
}

// ---------- favoritas ----------
function favoritas() { return ler(CHAVE_FAVORITAS, []); }

function atualizarFavoritas() {
  const favs = favoritas();
  const ehFav = cidade && favs.some((f) => f.id === cidade.id);
  $("btn-fav").textContent = ehFav ? "★" : "☆";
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

async function iniciar() {
  $("versao").textContent = `v${VERSAO}`;
  ligarEventos();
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
