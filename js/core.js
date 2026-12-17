// Cálculos e utilidades compartilhados pelas páginas do Compara Whey.
(function () {
  "use strict";

  var LEUCINA_META = 2000;
  var CLASSES = { "muito-bom": "Muito bom", "bom": "Bom", "regular": "Regular", "ruim": "Ruim" };

  // Pesos da nota geral. Sem preço não há nota; sem leucina, o peso dela é redistribuído.
  var PESOS = { pureza: 0.4, leucina: 0.25, custo: 0.35 };

  function concentracao(proteina, porcao) {
    if (!porcao || porcao <= 0 || proteina < 0) return null;
    return Math.round((proteina / porcao) * 100) / 100;
  }

  function classificar(c) {
    if (c === null) return null;
    if (c > 0.75) return "muito-bom";
    if (c >= 0.70) return "bom";
    if (c >= 0.60) return "regular";
    return "ruim";
  }

  function escala(v, min, max) {
    var t = (v - min) / (max - min);
    return Math.round(Math.max(0, Math.min(1, t)) * 100) / 10; // 0 a 10, 1 casa
  }

  /* ===== Lojas de cada whey =====
     Até 4 lojas: primeiro as de afiliado (afiliados.js: Mercado Livre, Shopee), depois as outras
     pelo menor preço. Preços vêm de precos.json (campo "lojas", rotina diária) e, para lojas
     sem esse campo, do histórico geral agrupado por loja. */
  var MAX_LOJAS = 4;
  var LOJA_RECENTE_DIAS = 7; // preço mais velho que isso não vira o preço de referência
  var PRECO_VALIDO_DIAS = 14; // preço mais velho que isso não é mostrado (a loja pode ter mudado o preço ou saído do ar)

  // Página de busca/listagem não garante o produto: a loja com esse tipo de link não é mostrada
  // (mesma regra do limpar_precos.py, no repositório de dados)
  var LISTAGEM = /^https?:\/\/[^\/]+.*(\/(busca|buscar|search|pesquisa|nav|lista|categoria|s)([\/?]|$)|[?&](q|query|busca|search|termo|ft)=)/i;
  function linkListagem(url) { return LISTAGEM.test(url || ""); }

  function ordenarHist(h) {
    return h.slice().sort(function (a, b) { return a.data < b.data ? -1 : 1; });
  }

  function juntarHist(destino, pontos) {
    (pontos || []).forEach(function (p) {
      if (!p || !p.data || !p.valor) return;
      var igual = destino.filter(function (q) { return q.data === p.data; })[0];
      if (igual) igual.valor = p.valor; else destino.push({ data: p.data, valor: p.valor });
    });
  }

  function montarLojas(w) {
    var mapa = {}, ordem = [];
    function pegar(nome) {
      if (!mapa[nome]) {
        mapa[nome] = { loja: nome, valor: null, data: null, url: "", link: "", afiliado: false, embalagem: w.embalagem, historico: [] };
        ordem.push(nome);
      }
      return mapa[nome];
    }
    // histórico geral: cada ponto com loja vira um ponto da série daquela loja
    (w.historico || []).forEach(function (p) { if (p.loja) juntarHist(pegar(p.loja).historico, [p]); });
    // lojas da rotina diária
    (w.lojas || []).forEach(function (l) {
      if (!l || !l.loja || linkListagem(l.url)) return;
      var o = pegar(l.loja);
      if (l.url) o.url = l.url;
      if (l.embalagem) o.embalagem = l.embalagem;
      if (l.aPartir) o.aPartir = true; // preço "a partir de" (pode ser de outra variação)
      juntarHist(o.historico, l.historico);
      if (l.valor && l.data) juntarHist(o.historico, [{ data: l.data, valor: l.valor }]);
    });
    // oferta atual
    if (w.oferta && w.oferta.loja && w.oferta.valor && !linkListagem(w.oferta.url)) {
      var of = pegar(w.oferta.loja);
      if (w.oferta.url) of.url = w.oferta.url;
      if (w.oferta.afiliado) of.link = w.oferta.afiliado;
      if (w.oferta.data) juntarHist(of.historico, [{ data: w.oferta.data, valor: w.oferta.valor }]);
    }
    // links de afiliado (fixos, nunca sobrescritos pela rotina)
    ((window.AFILIADOS || {})[w.id] || []).forEach(function (a) {
      var o = pegar(a.loja);
      o.afiliado = true;
      o.link = a.link;
      if (a.aPartir) o.aPartir = true; // preço "a partir de" (pode ser de outra variação)
      if (a.url && !o.url) o.url = a.url;
      if (a.embalagem) o.embalagem = a.embalagem;
      juntarHist(o.historico, a.historico);
    });

    var hoje = hojeIso();
    var lista = ordem.map(function (n) {
      var o = mapa[n];
      o.historico = ordenarHist(o.historico);
      var ult = o.historico[o.historico.length - 1];
      if (ult) { o.valor = ult.valor; o.data = ult.data; }
      // preço vencido: some da lista (link de afiliado fica, com "ver preço"); o histórico continua no gráfico
      o.vencido = !!(o.data && diasEntre(o.data, hoje) > PRECO_VALIDO_DIAS);
      if (o.vencido) { o.valor = null; o.data = null; }
      o.link = o.link || o.url;
      return o;
    }).filter(function (o) { return o.link && (o.afiliado || !o.vencido); }); // sem link não dá para comprar

    var afil = lista.filter(function (o) { return o.afiliado; });
    var outras = lista.filter(function (o) { return !o.afiliado; }).sort(function (a, b) {
      if (!a.valor || !b.valor) return a.valor ? -1 : b.valor ? 1 : 0;
      return a.valor - b.valor;
    });
    return afil.concat(outras).slice(0, MAX_LOJAS);
  }

  function mesmoTamanho(a, b) { return Math.abs(a - b) <= 10; }

  /* A loja com o menor preço por grama vira o preço de referência (os custos usam o tamanho do pote dela).
     Vale o último preço de cada loja: se ela aumentou, o valor antigo não conta mais. Primeiro os preços
     recentes; sem nenhum, os que ainda não venceram. */
  function ofertaDasLojas(w, lojas) {
    var hoje = hojeIso();
    var comPreco = lojas.filter(function (l) { return l.valor && l.data && l.embalagem && !l.aPartir; });
    var recentes = comPreco.filter(function (l) { return diasEntre(l.data, hoje) <= LOJA_RECENTE_DIAS; });
    var validas = recentes.length ? recentes : comPreco;
    if (!validas.length) {
      var afil = lojas.filter(function (l) { return l.afiliado; })[0];
      return { valor: null, loja: null, data: null, url: afil ? afil.link : "", afiliado: "" };
    }
    var melhor = validas.reduce(function (a, b) {
      var pa = a.valor / a.embalagem, pb = b.valor / b.embalagem;
      if (pb < pa) return b;
      if (pb === pa && b.afiliado && !a.afiliado) return b; // empate: link de afiliado
      return a;
    });
    return { valor: melhor.valor, loja: melhor.loja, data: melhor.data, url: melhor.url || melhor.link,
      afiliado: melhor.link !== melhor.url ? melhor.link : "", embalagem: melhor.embalagem };
  }

  function enriquecer(w) {
    var lojas = montarLojas(w);
    var oferta = ofertaDasLojas(w, lojas);
    w = Object.assign({}, w, { oferta: oferta, embalagem: oferta.embalagem || w.embalagem });
    var conc = concentracao(w.proteina, w.porcao);
    var preco = w.oferta && w.oferta.valor;
    var porcoes = w.embalagem / w.porcao;
    var protPote = w.embalagem * (w.proteina / w.porcao);
    var custoDose = preco ? preco / porcoes : null;
    var custo100 = preco ? (preco / protPote) * 100 : null;
    var precoKg = preco ? (preco / w.embalagem) * 1000 : null;

    var notas = {
      pureza: escala(conc, 0.5, 0.9),
      leucina: w.leucina === null ? null : escala(w.leucina, 1500, 3000),
      custo: custo100 === null ? null : escala(-custo100, -60, -15)
    };
    var soma = 0, pesos = 0;
    Object.keys(PESOS).forEach(function (k) {
      if (notas[k] !== null) { soma += notas[k] * PESOS[k]; pesos += PESOS[k]; }
    });
    notas.geral = notas.custo === null ? null : Math.round((soma / pesos) * 10) / 10;

    var link = w.oferta ? (w.oferta.afiliado || w.oferta.url || "") : "";

    return Object.assign({}, w, {
      nutri: (window.NUTRI || {})[w.id] || {},
      qual: (window.QUALIDADE || {})[w.id] || {},
      precoInfo: infoPreco(w, lojas),
      conc: conc,
      classe: classificar(conc),
      porcoes: porcoes,
      custoDose: custoDose,
      custo100: custo100,
      precoKg: precoKg,
      preco: preco || null,
      notas: notas,
      link: link,
      lojas: lojas,
      leucinaOk: w.leucina !== null && w.leucina > LEUCINA_META
    });
  }

  /* Histórico de preço da loja de referência: variação desde a coleta anterior, menor preço em 30 dias e idade.
     Tudo na mesma loja: trocar de loja não é "preço subiu/caiu". */
  var DIA = 86400000;
  function hojeIso() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function diasEntre(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / DIA); }

  function infoPreco(w, lojas) {
    var info = { variacao: null, menor30: false, dias: null };
    if (!w.oferta || !w.oferta.valor || !w.oferta.data) return info;
    info.dias = Math.max(0, diasEntre(w.oferta.data, hojeIso()));
    var l = lojas.filter(function (x) { return x.loja === w.oferta.loja; })[0];
    var antes = pontosAntes(l);
    if (!antes.length) return info;
    var ant = antes[antes.length - 1];
    if (diasEntre(ant.data, l.data) <= LOJA_RECENTE_DIAS) info.variacao = (l.valor - ant.valor) / ant.valor;
    // Menor da janela e pelo menos 5% abaixo da média (preço parado não é "menor preço")
    var ref = mediaAntes(l);
    info.menor30 = ref !== null && l.valor <= ref.min && l.valor <= ref.media * 0.95;
    return info;
  }

  // Preços da loja nos 30 dias antes do último
  function pontosAntes(l) {
    return ((l && l.data && l.historico) || []).filter(function (p) {
      var d = diasEntre(p.data, l.data);
      return d > 0 && d <= 30 && p.valor;
    });
  }
  // Média e mínimo desses preços, ou null: precisa de pelo menos 3 coletas cobrindo 7 dias ou mais
  function mediaAntes(l) {
    var antes = pontosAntes(l);
    if (antes.length < 3 || diasEntre(antes[0].data, l.data) < 7) return null;
    var valores = antes.map(function (p) { return p.valor; });
    return { media: valores.reduce(function (s, v) { return s + v; }, 0) / valores.length, min: Math.min.apply(null, valores) };
  }

  function fmt(n, casas) {
    return n.toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
  }
  function fmtG(n) { return (Number.isInteger(n) ? fmt(n, 0) : fmt(n, 1)) + " g"; }
  function fmtR(n) { return "R$ " + fmt(n, 2); }
  function fmtData(iso) {
    var p = iso.split("-");
    return p[2] + "/" + p[1] + "/" + p[0];
  }
  function fmtPeso(g) { return g >= 1000 ? fmt(g / 1000, g % 1000 ? 1 : 0) + " kg" : fmt(g, 0) + " g"; }

  function semAcento(s) {
    return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function selo(classe) {
    return el("span", "selo selo--" + classe, CLASSES[classe]);
  }

  function leucinaNode(w) {
    var wrap = el("span", "leu");
    if (w.leucina === null) {
      wrap.appendChild(el("span", "leu__valor leu__valor--nd", "Não informada"));
      return wrap;
    }
    wrap.appendChild(el("span", "leu__valor" + (w.leucinaOk ? " leu__valor--ok" : " leu__valor--baixo"),
      fmt(w.leucina, 0) + " mg"));
    if (w.leucinaFonte === "estimada") {
      var t = el("span", "leu__tag", "estimada");
      t.title = "Não encontramos no rótulo. Estimativa: cerca de 10,5% da proteína.";
      wrap.appendChild(t);
    }
    return wrap;
  }

  function medidor(c) {
    var pct = Math.max(0, Math.min(1, (c - 0.4) / 0.6)) * 100;
    var m = el("span", "medidor");
    m.setAttribute("aria-hidden", "true");
    var f = el("span", "medidor__fill medidor__fill--" + classificar(c));
    f.style.width = pct + "%";
    m.appendChild(f);
    return m;
  }

  function nota(n, grande) {
    if (n === null) return el("span", "nota nota--nd", "Sem nota");
    var s = el("span", "nota" + (grande ? " nota--grande" : ""));
    s.appendChild(el("span", "nota__n", fmt(n, 1)));
    s.appendChild(el("span", "nota__de", "/10"));
    return s;
  }

  // Foto do produto (imagens das lojas, em /img/produtos/<id>.webp). Sem foto: ilustração com as iniciais da marca.
  var FOTOS = ["integralmedica-100-pure", "max-100-whey", "growth-concentrado", "on-gold-standard",
    "essential-hi-whey", "black-skull-whey-zero", "probiotica-pure-whey", "dux-concentrado", "max-top-whey-3w",
    "atlhetica-best-whey", "vitafor-isofort", "darkness-dark-whey", "adaptogen-tasty-iso", "new-millen-iso",
    "under-labz-crush", "under-labz-iso-hydro", "integralmedica-nutri-whey", "growth-isolado",
    "growth-3w", "growth-hidrolisado", "growth-zero-lactose", "growth-medium", "integralmedica-iso-triple-zero",
    "max-iso-whey", "black-skull-whey-hd", "dux-isolado", "dux-hidrolisado", "probiotica-3w", "probiotica-iso-pro",
    "atlhetica-best-whey-iso", "vitafor-whey-fort-3w", "new-millen-whey-100", "adaptogen-tasty-whey-3w", "essential-cacao-whey"];
  var CORES_TIPO = { "Isolado": "#0B8BD6", "Hidrolisado": "#6B4FD8", "Concentrado": "#0B2540", "Blend": "#E8590C" };
  function pote(w, urgente) {
    var cor = CORES_TIPO[w.tipo] || "#0B2540";
    var iniciais = w.marca.split(/\s+/).filter(function (p) { return p.length > 2; })
      .slice(0, 2).map(function (p) { return p[0]; }).join("").toUpperCase() || w.marca.slice(0, 2).toUpperCase();
    var wrap = el("div", "pote");
    wrap.setAttribute("aria-hidden", "true");
    var svg =
      '<svg viewBox="0 0 80 96" width="80" height="96">' +
      '<rect x="14" y="4" width="52" height="14" rx="4" fill="' + cor + '" opacity=".85"/>' +
      '<path d="M10 22h60l-3 66a6 6 0 0 1-6 6H19a6 6 0 0 1-6-6z" fill="' + cor + '"/>' +
      '<rect x="16" y="40" width="48" height="30" rx="3" fill="#fff"/>' +
      '<text x="40" y="61" text-anchor="middle" font-family="Plus Jakarta Sans, sans-serif" font-weight="800" font-size="15" fill="' + cor + '">' + iniciais + '</text>' +
      '</svg>';
    if (FOTOS.indexOf(w.id) >= 0) {
      var img = new Image();
      img.alt = "";
      if (urgente) img.fetchPriority = "high"; else img.loading = "lazy"; // foto principal: sem esperar
      img.decoding = "async";
      img.width = 160; img.height = 160;
      img.src = "/img/produtos/" + w.id + ".webp";
      img.onerror = function () { wrap.classList.remove("pote--foto"); wrap.innerHTML = svg; };
      wrap.classList.add("pote--foto");
      wrap.appendChild(img);
    } else {
      wrap.innerHTML = svg;
    }
    return wrap;
  }

  // Miniatura para lista e seletor (só quando há foto)
  function miniatura(w, classe) {
    if (FOTOS.indexOf(w.id) < 0) return null;
    var img = new Image();
    img.className = classe;
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.width = 48; img.height = 48;
    img.src = "/img/produtos/" + w.id + ".webp";
    img.onerror = function () { img.remove(); };
    return img;
  }

  // Selo de preço (prioridade: menor em 30 dias, caiu, subiu). Variações abaixo de 3% são ignoradas.
  function seloPreco(w) {
    var p = w.precoInfo;
    if (!w.preco || !p) return null;
    if (p.menor30) return el("span", "preco-selo preco-selo--menor", "Menor preço em 30 dias");
    if (p.variacao !== null && Math.abs(p.variacao) >= 0.03) {
      var pct = fmt(Math.abs(p.variacao) * 100, 0) + "%";
      return p.variacao < 0
        ? el("span", "preco-selo preco-selo--caiu", "↓ Caiu " + pct)
        : el("span", "preco-selo preco-selo--subiu", "↑ Subiu " + pct);
    }
    return null;
  }

  // Veredito de preço: o preço de referência contra a média dos últimos 30 dias na mesma loja.
  // Precisa de pelo menos 3 coletas anteriores cobrindo 7 dias ou mais; diferenças abaixo de 5% contam como normal.
  function vereditoPreco(w) {
    if (!w.preco || !w.oferta) return null;
    var l = (w.lojas || []).filter(function (x) { return x.loja === w.oferta.loja && !x.aPartir; })[0];
    var ref = mediaAntes(l);
    if (!ref) return null;
    var media = ref.media;
    var dif = w.preco - media, pct = dif / media;
    if (pct <= -0.05) return el("p", "veredito veredito--bom", "Abaixo do normal: " + fmtR(-dif) + " a menos que a média dos últimos 30 dias " + naLoja(l.loja) + ".");
    if (pct >= 0.05) return el("p", "veredito veredito--alto", "Acima do normal: " + fmtR(dif) + " a mais que a média dos últimos 30 dias " + naLoja(l.loja) + ". Vale olhar as outras lojas.");
    return el("p", "veredito", "Preço dentro do normal dos últimos 30 dias " + naLoja(l.loja) + ".");
  }

  // "30 porções (900 g)"
  function textoPorcoes(w) {
    return fmt(Math.floor(w.porcoes), 0) + " porções (" + fmtPeso(w.embalagem) + ")";
  }

  // "no Mercado Livre", "na Droga Raia", "nas Casas Bahia"
  function naLoja(nome) {
    if (/^(Casas|Drogarias|Lojas) /.test(nome)) return "nas " + nome;
    return (/^(Mercado|Magazine|Preço|Extra$|Carrefour|Hiper|Submarino)/.test(nome) ? "no " : "na ") + nome;
  }

  // "30 porções (900 g) na Loja, atualizado ontem" (sem vírgula sobrando quando falta a data)
  function textoOferta(w) {
    var t = textoPorcoes(w) + " " + naLoja(w.oferta.loja);
    var at = textoAtualizado(w);
    return at ? t + ", " + at : t;
  }

  function textoAtualizado(w) {
    var d = w.precoInfo && w.precoInfo.dias;
    if (d === null || d === undefined) return "";
    if (d === 0) return "preço de hoje";
    if (d === 1) return "atualizado ontem";
    return "atualizado há " + d + " dias";
  }

  // Selos de qualidade: só aparecem quando há fato com fonte (detalhes na página de comparação)
  function chipsQualidade(w) {
    var q = w.qual || {};
    var box = el("span", "qual");
    if (q.certificacao) box.appendChild(el("span", "qual__chip qual__chip--ok", "✓ " + q.certificacao.nome + " (EUA)"));
    if (q.senacon === "produto") {
      var s = el("span", "qual__chip qual__chip--atencao", "⚠ Citado em lista da Senacon (2024)");
      s.title = "Contestado pelo fabricante. Veja os detalhes na página de comparação.";
      box.appendChild(s);
    }
    if (q.ingredientes === "alerta") box.appendChild(el("span", "qual__chip qual__chip--atencao", "⚠ Contém colágeno"));
    return box.children.length ? box : null;
  }

  // Selos de dieta a partir da tabela nutricional
  function chipsDieta(w) {
    var n = w.nutri || {};
    var box = el("span", "dieta");
    if (n.lactose === "zero") box.appendChild(el("span", "dieta__chip dieta__chip--ok", "Zero lactose"));
    else if (n.lactose === "baixa") box.appendChild(el("span", "dieta__chip", "Baixa lactose"));
    if (n.semGluten === true) box.appendChild(el("span", "dieta__chip", "Sem glúten"));
    if (n.adocante === "sem adoçante") box.appendChild(el("span", "dieta__chip", "Sem adoçante"));
    return box.children.length ? box : null;
  }

  function botaoLoja(w, texto) {
    if (!w.link) {
      return el("span", "loja loja--sem", "Link em breve");
    }
    var a = el("a", "loja", texto || (w.oferta.loja ? "Ver " + naLoja(w.oferta.loja) : "Ver na loja"));
    a.href = w.link;
    a.target = "_blank";
    a.rel = "sponsored nofollow noopener";
    return a;
  }

  // Cores fixas para as lojas de afiliado; as outras lojas usam a paleta na ordem em que aparecem.
  // Todas com contraste de pelo menos 3:1 sobre branco (linhas do gráfico).
  var CORES_FIXAS = { "Mercado Livre": "#A87700", "Shopee": "#D73211" };
  var CORES_OUTRAS = ["#0B8BD6", "#6B4FD8", "#11864A", "#0B2540"];
  function coresLojas(lojas) {
    var livres = CORES_OUTRAS.slice(), mapa = {};
    lojas.forEach(function (l) { if (CORES_FIXAS[l.loja]) mapa[l.loja] = CORES_FIXAS[l.loja]; });
    lojas.forEach(function (l) { if (!mapa[l.loja]) mapa[l.loja] = livres.shift() || "#5B6B7B"; });
    return mapa;
  }

  // Lista "Onde comprar": até 4 lojas, cada uma com preço e botão
  function listaLojas(w) {
    var box = el("div", "lojas");
    var lojas = (w.lojas || []).filter(function (l) { return l.link; });
    if (!lojas.length) {
      box.appendChild(el("span", "loja loja--sem", "Link em breve"));
      return box;
    }
    var cores = coresLojas(w.lojas);
    var ul = el("ul", "lojas__lista");
    var temAfiliado = false;
    lojas.forEach(function (l) {
      var li = el("li", "lojas__item" + (w.oferta && l.loja === w.oferta.loja ? " lojas__item--melhor" : ""));
      var nome = el("span", "lojas__nome");
      var ponto = el("span", "lojas__cor");
      ponto.style.background = cores[l.loja];
      nome.appendChild(ponto);
      nome.appendChild(document.createTextNode(l.loja));
      if (!mesmoTamanho(l.embalagem, w.embalagem)) nome.appendChild(el("span", "lojas__tam", "(" + fmtPeso(l.embalagem) + ")"));
      li.appendChild(nome);
      var preco = el("span", "lojas__preco");
      if (l.valor) {
        if (l.aPartir) preco.appendChild(el("span", "lojas__data", "a partir de"));
        preco.appendChild(el("span", "lojas__valor", fmtR(l.valor)));
        var dias = l.data ? Math.max(0, diasEntre(l.data, hojeIso())) : null;
        if (dias !== null) preco.appendChild(el("span", "lojas__data", dias === 0 ? "hoje" : dias === 1 ? "ontem" : "há " + dias + " dias"));
      } else {
        preco.appendChild(el("span", "lojas__data", "ver preço"));
      }
      li.appendChild(preco);
      var a = el("a", "lojas__ir", "Ver");
      a.href = l.link;
      a.target = "_blank";
      a.rel = "sponsored nofollow noopener";
      a.setAttribute("aria-label", "Ver " + w.nome + " " + naLoja(l.loja));
      li.appendChild(a);
      ul.appendChild(li);
      if (l.afiliado) temAfiliado = true;
    });
    box.appendChild(ul);
    var cupom = cupomPara(w);
    if (cupom) {
      box.appendChild(el("p", "lojas__cupom", "🎟️ Pode ter cupom no Mercado Livre: " + cupom.codigo + " (" + resumoCupom(cupom) +
        "). Vale para produtos participantes: aplique no carrinho para conferir."));
    }
    if (temAfiliado) box.appendChild(el("p", "lojas__aviso", "Alguns links são de afiliado: o Compara Whey pode ganhar uma comissão, sem custo extra para você."));
    return box;
  }

  /* ===== Cupons do Mercado Livre =====
     Vêm do cupons.json (GitHub Actions, fonte Promobit). Os gerais ("Selecionados") só aparecem na
     caixa de cupons; os de Suplementos/Saúde também viram o selo "Pode ter cupom" nos wheys cujo
     preço no Mercado Livre atinge o mínimo. Nenhum cupom é garantido para um produto específico. */
  var LINK_CUPONS = "https://www.mercadolivre.com.br/social/ferreiradasilvaalex61";
  var CUPONS_VALIDADE_DIAS = 2; // cupons.json mais velho que isso (coleta parada) é ignorado

  function cuponsValidos() {
    var agora = Date.now();
    return (window.CW.cupons || []).filter(function (c) {
      var fim = c.ate ? Date.parse(c.ate) : NaN;
      return isNaN(fim) || fim > agora;
    });
  }

  // "15% OFF acima de R$ 99, até R$ 60" / "R$ 40 OFF acima de R$ 199"
  function resumoCupom(c) {
    var t = c.pct ? c.pct + "% OFF" : fmtR(c.fixo).replace(/,00$/, "") + " OFF";
    if (c.minimo > 1) t += " acima de " + fmtR(c.minimo).replace(/,00$/, "");
    if (c.pct && c.teto) t += ", até " + fmtR(c.teto).replace(/,00$/, "");
    return t;
  }

  // Melhor cupom de suplementos para o preço do whey no Mercado Livre (ou null)
  function cupomPara(w) {
    var ml = (w.lojas || []).filter(function (l) { return /^Mercado Livre/.test(l.loja) && l.link && l.valor; })[0];
    if (!ml) return null;
    var melhor = null, economiaMelhor = 0;
    cuponsValidos().forEach(function (c) {
      if (!c.suplementos || !c.codigo || ml.valor < c.minimo) return;
      var economia = c.pct ? ml.valor * c.pct / 100 : c.fixo;
      if (c.pct && c.teto) economia = Math.min(economia, c.teto);
      if (economia > economiaMelhor) { melhor = c; economiaMelhor = economia; }
    });
    return melhor;
  }

  function seloCupom(w) {
    var c = cupomPara(w);
    if (!c) return null;
    var s = el("span", "cupom-selo", "🎟️ Pode ter cupom no ML: " + c.codigo);
    s.title = resumoCupom(c) + ". Vale para produtos participantes; confira no carrinho.";
    return s;
  }

  function copiarCodigo(botao, codigo) {
    function ok() {
      botao.textContent = "Copiado!";
      setTimeout(function () { botao.textContent = "Copiar"; }, 1800);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(codigo).then(ok, function () { botao.textContent = codigo; });
    } else {
      botao.textContent = codigo;
    }
  }

  // Caixa "Cupons do Mercado Livre hoje" (ou null quando não há cupom válido)
  function caixaCupons(max) {
    var lista = cuponsValidos().slice(0, max || 4);
    if (!lista.length) return null;
    var box = el("div", "cupons");
    var ul = el("ul", "cupons__lista");
    lista.forEach(function (c) {
      var li = el("li", "cupom" + (c.suplementos ? " cupom--suple" : ""));
      li.appendChild(el("span", "cupom__desc", resumoCupom(c)));
      li.appendChild(el("span", "cupom__onde", c.suplementos ? "em " + c.categoria : "em produtos selecionados"));
      var cod = el("div", "cupom__cod");
      if (c.codigo) {
        cod.appendChild(el("code", "cupom__codigo", c.codigo));
        var b = el("button", "cupom__copiar", "Copiar");
        b.type = "button";
        b.setAttribute("aria-label", "Copiar o cupom " + c.codigo);
        b.addEventListener("click", function () { copiarCodigo(b, c.codigo); });
        cod.appendChild(b);
      } else {
        cod.appendChild(el("span", "cupom__auto", "Desconto automático, sem código"));
      }
      li.appendChild(cod);
      if (c.ate) li.appendChild(el("span", "cupom__ate", "Válido até " + fmtData(c.ate.slice(0, 10)) + " ou enquanto durar o limite de usos"));
      else li.appendChild(el("span", "cupom__ate", "Enquanto durar o limite de usos"));
      ul.appendChild(li);
    });
    box.appendChild(ul);
    var rod = el("div", "cupons__rodape");
    rod.appendChild(el("p", "cupons__aviso", "Os cupons valem para produtos participantes: aplique o código no carrinho do Mercado Livre para ver se o seu whey entra. Fonte: Promobit."));
    var a = el("a", "loja cupons__ir", "Ver ofertas no Mercado Livre");
    a.href = LINK_CUPONS;
    a.target = "_blank";
    a.rel = "sponsored nofollow noopener";
    rod.appendChild(a);
    box.appendChild(rod);
    return box;
  }

  window.CW = {
    LEUCINA_META: LEUCINA_META,
    CLASSES: CLASSES,
    PESOS: PESOS,
    concentracao: concentracao,
    classificar: classificar,
    dados: (window.WHEYS || []).map(enriquecer),
    fmt: fmt, fmtG: fmtG, fmtR: fmtR, fmtData: fmtData, fmtPeso: fmtPeso,
    semAcento: semAcento,
    el: el, selo: selo, leucinaNode: leucinaNode, medidor: medidor, nota: nota, botaoLoja: botaoLoja, listaLojas: listaLojas, coresLojas: coresLojas, pote: pote, miniatura: miniatura, naLoja: naLoja,
    seloPreco: seloPreco, textoAtualizado: textoAtualizado, textoPorcoes: textoPorcoes, textoOferta: textoOferta, chipsDieta: chipsDieta, chipsQualidade: chipsQualidade,
    vereditoPreco: vereditoPreco,
    cupons: [], cupomPara: cupomPara, seloCupom: seloCupom, caixaCupons: caixaCupons, resumoCupom: resumoCupom
  };

  // Preços atualizados diariamente por uma rotina na nuvem no repositório do GitHub.
  // Se o GitHub não responder, o site usa os preços embutidos em data.js.
  var PRECOS_URL = "https://raw.githubusercontent.com/leekh-cyber/compara-whey-dados/main/precos.json";

  function aplicarPrecos(json) {
    var mapa = (json && json.wheys) || {};
    (window.WHEYS || []).forEach(function (w) {
      var p = mapa[w.id];
      if (!p) return;
      if (p.oferta) w.oferta = p.oferta;
      if (Array.isArray(p.historico)) w.historico = p.historico;
      if (Array.isArray(p.lojas)) w.lojas = p.lojas;
    });
    window.CW.dados = window.WHEYS.map(enriquecer);
    window.CW.precosAtualizados = json.atualizado || null;
  }

  function comLimite(promessa, ms) {
    return Promise.race([promessa, new Promise(function (_, rejeitar) {
      setTimeout(function () { rejeitar(new Error("tempo")); }, ms);
    })]);
  }

  /* ===== Avaliações (Supabase) =====
     A chave publishable é pública por natureza; a segurança vem das regras (RLS) da tabela:
     visitantes só leem avaliações visíveis e enviam novas. */
  var SB_URL = "https://pnhspufnboxubpbwabrg.supabase.co/rest/v1";
  var SB_KEY = "sb_publishable_lo9MH28JiQJW22qhLLNJIw_S_R8goJl";
  var SB_HEADERS = { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY };

  function sb(caminho, opcoes) {
    opcoes = opcoes || {};
    opcoes.headers = Object.assign({}, SB_HEADERS, opcoes.headers || {});
    return fetch(SB_URL + caminho, opcoes).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(t || ("HTTP " + r.status)); });
      return r.status === 204 || r.status === 201 ? null : r.json();
    });
  }

  var resumo = {};
  function carregarResumo() {
    return sb("/avaliacoes_resumo?select=whey_id,media,total").then(function (linhas) {
      resumo = {};
      (linhas || []).forEach(function (l) { resumo[l.whey_id] = { media: Number(l.media), total: l.total }; });
      return resumo;
    });
  }

  // Tags opcionais das avaliações. Se a coluna "tags" ainda não existir no banco, o site segue sem elas.
  var TAGS = {
    "dissolve-bem": "Dissolve bem", "sabor-bom": "Sabor bom", "custo-beneficio": "Bom custo-benefício",
    "nao-estufa": "Não estufa", "embalagem-boa": "Embalagem boa", "compraria-de-novo": "Compraria de novo"
  };
  var tagsAtivas = true;

  function listarAval(id, comTags) {
    var campos = "id,estrelas,nome,comentario,criado_em" + (comTags ? ",tags" : "");
    return sb("/avaliacoes?select=" + campos + "&whey_id=eq." + encodeURIComponent(id) + "&order=criado_em.desc&limit=30");
  }
  function postAval(dados) {
    return sb("/avaliacoes", {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify(dados)
    });
  }

  var avaliacoes = {
    // false quando o banco não respondeu: o site esconde os convites e a seção de avaliações
    noAr: true,
    TAGS: TAGS,
    tagsAtivas: function () { return tagsAtivas; },
    resumoDe: function (id) { return resumo[id] || null; },
    recarregarResumo: carregarResumo,
    listar: function (id) {
      if (!tagsAtivas) return listarAval(id, false);
      return listarAval(id, true).catch(function (e) {
        if (String(e.message).indexOf("tags") === -1) throw e;
        tagsAtivas = false;
        return listarAval(id, false);
      });
    },
    enviar: function (dados) {
      if (!tagsAtivas || !dados.tags || !dados.tags.length) {
        var semTags = Object.assign({}, dados);
        delete semTags.tags;
        return postAval(semTags);
      }
      return postAval(dados).catch(function (e) {
        if (String(e.message).indexOf("tags") === -1) throw e;
        tagsAtivas = false;
        var semTags = Object.assign({}, dados);
        delete semTags.tags;
        return postAval(semTags);
      });
    }
  };

  // Estrelas para exibir (somente leitura)
  function estrelas(media, total, compacto) {
    var wrap = el("span", "estrelas" + (compacto ? " estrelas--compacto" : ""));
    if (!total) {
      wrap.appendChild(el("span", "estrelas__vazio", "Sem avaliações"));
      return wrap;
    }
    var barra = el("span", "estrelas__barra");
    barra.setAttribute("role", "img");
    barra.setAttribute("aria-label", fmt(media, 1) + " de 5 estrelas");
    var cheio = el("span", "estrelas__cheio", "★★★★★");
    cheio.style.width = (media / 5) * 100 + "%";
    barra.appendChild(el("span", "estrelas__fundo", "★★★★★"));
    barra.appendChild(cheio);
    wrap.appendChild(barra);
    wrap.appendChild(el("span", "estrelas__num", fmt(media, 1)));
    wrap.appendChild(el("span", "estrelas__total", "(" + total + ")"));
    return wrap;
  }

  window.CW.avaliacoes = avaliacoes;
  window.CW.estrelas = estrelas;

  var precos = comLimite(
    fetch(PRECOS_URL, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }), 4000
  ).then(aplicarPrecos).catch(function () { /* mantém os preços embutidos */ });

  var notasVisitantes = comLimite(carregarResumo(), 2000).catch(function () { avaliacoes.noAr = false; });

  var CUPONS_URL = "https://raw.githubusercontent.com/leekh-cyber/compara-whey-dados/main/cupons.json";
  var cupons = comLimite(
    fetch(CUPONS_URL, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }), 2000
  ).then(function (json) {
    var idade = json.atualizado ? (Date.now() - new Date(json.atualizado).getTime()) / 864e5 : Infinity;
    if (idade <= CUPONS_VALIDADE_DIAS && Array.isArray(json.cupons)) window.CW.cupons = json.cupons;
  }).catch(function () { /* site funciona sem cupons */ });

  window.CW.pronto = Promise.all([precos, notasVisitantes, cupons]);
})();
