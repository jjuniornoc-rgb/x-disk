// Interface do x-Disk (sem Node: só window.api via preload)
// Elementos fixos do index.html: o id sempre existe; any evita um cast por campo (input, botão, select...).
// shortcut: $ devolve any (sem checagem de tipo do elemento), tipar por id se a tela crescer.
(() => {
const $ = (id: string): any => document.getElementById(id);
type Resposta = { ok: true; data?: any } | { ok: false; error: string };
type Api = Record<string, (...a: unknown[]) => Promise<Resposta>> & {
  aoErro(fn: (m: string) => void): void;
  aoMudarEstado(fn: (s: any) => void): void;
  aoMudarMax(fn: (max: boolean) => void): void;
};
const api = (window as unknown as { api: Api }).api;
const Mascote = (window as any).Mascote;
let estado: any = null;
let emocaoFixa = 'auto';
let emocaoTemp: string | null = null;
let emocaoTempTimer: any = null;

function atualizarMascotes() {
  if (!Mascote) return;
  const em = Mascote.resolverDeEstado(estado, { temp: emocaoTemp, fixa: emocaoFixa });
  Mascote.aplicar('.mascote-slot', em);
  Mascote.aplicar($('emoPreview'), emocaoFixa === 'auto' ? em : emocaoFixa);
}

function piscarMascote(em: string, ms = 3200) {
  emocaoTemp = em;
  clearTimeout(emocaoTempTimer);
  emocaoTempTimer = setTimeout(() => { emocaoTemp = null; atualizarMascotes(); }, ms);
  atualizarMascotes();
}
let telaAtual = 'unidade';
let aba = 'qr';
let qrPedido = false;
let qrFalhas = 0;
let qrRetryT: ReturnType<typeof setTimeout> | undefined;
let trocandoLetra = false;

const fmt = (b: number) => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), u.length - 1);
  return (b / 1024 ** i).toFixed(i ? 1 : 0).replace('.', ',') + ' ' + u[i];
};

let toastT: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string, erro?: boolean) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('oculto');
  t.classList.toggle('erro', !!erro);
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('oculto'), erro ? 7000 : 3500);
}

async function chamar(botao: HTMLButtonElement | null, fn: string, ...args: unknown[]): Promise<any> {
  if (botao) botao.disabled = true;
  try {
    const r = await api[fn](...args);
    if (!r.ok) { toast(r.error, true); return null; }
    return r.data === undefined ? true : r.data;
  } finally { if (botao) botao.disabled = false; }
}

function mostrar(id: string) {
  for (const s of document.querySelectorAll<HTMLElement>('.tela')) s.classList.toggle('oculto', s.id !== id);
}

function render(s: any) {
  estado = s;
  const logado = s.status === 'conectado' || s.status === 'montado';
  $('lateral').classList.toggle('oculto', !logado);

  if (!logado) {
    if (conversas !== null) {
      conversas = null;
      $('listaConv').innerHTML = '<p class="vazio">Abra esta aba conectado para carregar suas conversas.</p>';
    }
    if (pastasAssin) {
      pastasAssin = '';
      $('listaPastas').innerHTML = '<p class="vazio">Nenhuma pasta ainda. Crie uma pasta na unidade ou um canal privado no Telegram.</p>';
    }
    mostrar('telaLogin');
    const semChave = !s.hasApi;
    $('passoChave').classList.toggle('oculto', !semChave);
    const reconectando = s.hasApi && s.status === 'reconectando';
    $('passoReconectando').classList.toggle('oculto', !reconectando);
    $('dicaReconectando').textContent = s.semRede ? 'Sem internet ou o Telegram não respondeu. Tentando de novo sozinho... (o login continua salvo)' : 'Usando o login salvo. Não precisa escanear de novo.';
    const inicio = s.hasApi && (s.status === 'desconectado' || s.status === 'aguardando-qr');
    $('abas').classList.toggle('oculto', !inicio);
    $('passoQr').classList.toggle('oculto', !(inicio && aba === 'qr'));
    $('passoTel').classList.toggle('oculto', !(inicio && aba === 'tel'));
    $('passoCod').classList.toggle('oculto', !s.hasApi || s.status !== 'aguardando-codigo');
    $('passoSenha').classList.toggle('oculto', !s.hasApi || s.status !== 'aguardando-senha');
    document.querySelectorAll<HTMLElement>('.aba').forEach((x) => x.classList.toggle('ativo', x.dataset.aba === aba));
    if (s.qr) { $('qrImg').src = s.qr.dataUrl; $('qrCarregando').classList.add('oculto'); qrFalhas = 0; clearTimeout(qrRetryT); }
    else { $('qrImg').removeAttribute('src'); $('qrCarregando').classList.remove('oculto'); }
    // QR Code começa sozinho, sem clicar em nada
    if (s.hasApi && aba === 'qr' && s.status === 'desconectado' && !qrPedido) { qrPedido = true; api.qrIniciar(); }
    if (s.status === 'aguardando-qr') qrPedido = true;
  } else {
    qrPedido = false;
    qrFalhas = 0;
    clearTimeout(qrRetryT);
    mostrar({ unidade: 'telaUnidade', sync: 'telaSync', opcoes: 'telaOpcoes', registro: 'telaRegistro' }[telaAtual]!);
    renderSync(s.sync);
  }

  // painel da unidade
  const m = s.mounted;
  atualizarMascotes();
  $('disco').classList.toggle('montado', !!m);
  $('discoTitulo').textContent = m ? `x-Disk (${m.letter}:)` : 'x-Disk';
  const db = $('discoBadge');
  if (db) {
    db.textContent = m ? 'Ativo' : (logado ? 'Desmontado' : 'Desconectado');
    db.classList.toggle('ok', !!m);
  }
  $('discoSub').textContent = m ? 'Montado no Explorador de Arquivos como um HD comum' : (logado ? 'Pronto para montar na letra selecionada' : 'Desconectado');
  $('discoUso').textContent = `${fmt(s.stats.bytes)} usados · espaço ilimitado`;
  $('btMontar').classList.toggle('oculto', !!m);
  $('btAbrir').classList.toggle('oculto', !m);
  $('btEnviarPainel').classList.toggle('oculto', !m);
  $('btDesmontar').classList.toggle('oculto', !m);
  $('letra').disabled = trocandoLetra;
  const sel = $('letra');
  const letras = [...new Set([...(m ? [m.letter] : []), ...s.freeLetters])].sort();
  const atual = m ? m.letter : (sel.value || s.letter);
  if (sel.dataset.l !== letras.join()) {
    sel.innerHTML = letras.map((L) => `<option value="${L}">${L}:</option>`).join('');
    sel.dataset.l = letras.join();
  }
  if (!trocandoLetra) sel.value = letras.includes(atual) ? atual : (letras.includes(s.letter) ? s.letter : letras[0] || '');
  $('nArq').textContent = s.stats.files.toLocaleString('pt-BR');
  $('nPastas').textContent = s.stats.dirs.toLocaleString('pt-BR');
  $('nUso').textContent = fmt(s.stats.bytes);
  $('nModo').textContent = m ? (m.mode === 'rclone' ? 'Completo' : 'Nativo') : '—';
  $('avisoWinfsp').classList.toggle('oculto', s.winfsp);
  if (s.channel) $('nomeCanal').textContent = s.channel.title;
  const mi = s.miniaturas;
  $('infoMiniaturas').textContent = !mi || !mi.ligado ? 'Desligado.' : !s.mounted ? 'Começa quando a unidade estiver montada.'
    : mi.total ? `${mi.feitos.toLocaleString('pt-BR')} de ${mi.total.toLocaleString('pt-BR')} prontos${mi.rodando ? ' — preparando...' : mi.feitos >= mi.total ? ' ✓' : ''}` : (mi.ativo ? 'Começando...' : '');
  $('infoPrevias').textContent = s.previas ? `Em uso: ${fmt(s.previas.bytes)} (${s.previas.arquivos.toLocaleString('pt-BR')} prévias)` : '';

  const at = $('atividade');
  const tb = $('txBadge');
  if (tb) {
    tb.textContent = s.activity.length ? `${s.activity.length} em andamento` : 'Ocioso';
    tb.classList.toggle('ok', s.activity.length > 0);
  }
  if (!s.activity.length) at.innerHTML = '<p class="vazio">Nenhuma transferência em andamento.</p>';
  else {
    at.innerHTML = '';
    for (const a of s.activity) {
      const pct = a.total ? Math.min(100, (a.done / a.total) * 100) : 0;
      const el = document.createElement('div');
      el.className = 'item';
      el.innerHTML = '<span class="tipo"></span><span class="nome"></span><span></span><div class="barra"><i></i></div>';
      el.children[0].textContent = a.type;
      el.children[1].textContent = a.name;
      el.children[2].textContent = a.total ? `${fmt(a.done)} / ${fmt(a.total)}` : fmt(a.done);
      (el.querySelector('.barra i') as HTMLElement).style.width = `${pct.toFixed(1)}%`;
      at.appendChild(el);
    }
  }
  if (s.sync) {
    const ativas = (s.sync.pastas || []).filter((p: any) => !p.off && !p.apagado).length;
    if ($('resPastas')) $('resPastas').textContent = String(ativas);
    if ($('resConvs')) $('resConvs').textContent = String(s.sync.marcadas || 0);
    if ($('resUltima')) $('resUltima').textContent = s.sync.ultimo ? quando(s.sync.ultimo) : 'Ainda não';
  }
  desenharLog(s.log);
}

// ---------- eventos ----------
$('btMin').onclick = () => api.janMinimizar();
$('btMax').onclick = () => api.janMaximizar();
$('btClose').onclick = () => api.janFechar();
api.aoMudarMax((max) => {
  $('btMax').title = max ? 'Restaurar' : 'Maximizar';
  $('btMax').querySelector('.ic-max')!.classList.toggle('oculto', max);
  $('btMax').querySelector('.ic-res')!.classList.toggle('oculto', !max);
});

function irPara(tela: string) {
  telaAtual = tela;
  document.querySelectorAll<HTMLElement>('.nav').forEach((x) => x.classList.toggle('ativo', x.dataset.tela === tela));
  if (telaAtual === 'opcoes') carregarOpcoes();
  if (telaAtual === 'sync' && !conversas) carregarConversas();
  if (estado) render(estado);
}
document.querySelectorAll<HTMLElement>('.nav').forEach((b) => b.addEventListener('click', () => irPara(b.dataset.tela ?? 'unidade')));
if ($('btIrSync')) $('btIrSync').onclick = () => irPara('sync');

let catLog = 'todos';
let ultimoLogAssin = '';
function classificarLog(linha: string): { ts: string; cat: 'erro' | 'rc' | 'ok' | 'motor'; tag: string; msg: string } {
  const m = /^\[(\d{2}:\d{2}:\d{2})\]\s*(.*)$/.exec(linha);
  const ts = m ? m[1]! : '';
  let msg = m ? m[2]! : linha;
  if (/\[rclone\]/i.test(msg)) {
    msg = msg.replace(/^\[rclone\]\s*/i, '');
    const ehErro = /\bERROR\b|falh|erro/i.test(msg);
    return { ts, cat: ehErro ? 'erro' : 'rc', tag: ehErro ? 'ERRO' : 'RCLONE', msg };
  }
  if (/\berro\b|falh|não consegui|exited|timeout/i.test(msg)) return { ts, cat: 'erro', tag: 'ERRO', msg };
  if (/montada|conectado|salvo|concluída|instalado/i.test(msg)) return { ts, cat: 'ok', tag: 'OK', msg };
  return { ts, cat: 'motor', tag: 'MOTOR', msg };
}

function desenharLog(linhas: string[]) {
  if (telaAtual !== 'registro') return;
  const log = $('log');
  const q = ($('filtroLog')?.value || '').trim().toLowerCase();
  const assin = `${catLog}\0${q}\0${linhas.length}\0${linhas[linhas.length - 1] || ''}`;
  if (assin === ultimoLogAssin) return;
  ultimoLogAssin = assin;
  const parsed = linhas.map((raw) => ({ raw, ...classificarLog(raw) }));
  const totalErros = parsed.filter((x) => x.cat === 'erro').length;
  if ($('cntLogTodos')) $('cntLogTodos').textContent = String(parsed.length);
  if ($('cntLogErros')) $('cntLogErros').textContent = String(totalErros);
  const vis = parsed.filter((x) => {
    if (catLog === 'motor' && x.cat !== 'motor' && x.cat !== 'ok') return false;
    if (catLog === 'rc' && x.cat !== 'rc') return false;
    if (catLog === 'erro' && x.cat !== 'erro') return false;
    return !q || x.raw.toLowerCase().includes(q);
  });
  if ($('logResumo')) $('logResumo').textContent = `${vis.length} evento(s) exibido(s)`;
  const fim = log.scrollTop + log.clientHeight >= log.scrollHeight - 16;
  log.innerHTML = '';
  if (!vis.length) {
    const p = document.createElement('p');
    p.className = 'vazio px-4 py-6 text-center';
    p.textContent = 'Nenhum evento para este filtro.';
    log.appendChild(p);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const it of vis) {
    const row = document.createElement('div');
    row.className = 'log-row';
    const ts = document.createElement('span');
    ts.className = 'log-ts';
    ts.textContent = it.ts || '—';
    const tag = document.createElement('span');
    tag.className = `log-tag ${it.cat === 'motor' ? '' : it.cat}`;
    tag.textContent = it.tag;
    const msg = document.createElement('span');
    msg.className = `log-msg ${it.cat === 'ok' || it.cat === 'erro' ? it.cat : ''}`;
    msg.textContent = it.msg;
    row.append(ts, tag, msg);
    frag.appendChild(row);
  }
  log.appendChild(frag);
  if (fim) log.scrollTop = log.scrollHeight;
}
document.querySelectorAll<HTMLElement>('#logFiltros .log-pill').forEach((b) => {
  b.onclick = () => {
    catLog = b.dataset.cat || 'todos';
    document.querySelectorAll<HTMLElement>('#logFiltros .log-pill').forEach((x) => x.classList.toggle('ativo', x === b));
    if (estado) desenharLog(estado.log || []);
  };
});
if ($('filtroLog')) $('filtroLog').addEventListener('input', () => { if (estado) desenharLog(estado.log || []); });
if ($('btCopiarLog')) $('btCopiarLog').onclick = async () => {
  try { await navigator.clipboard.writeText((estado?.log || []).join('\n')); toast('Log copiado.'); }
  catch { toast('Não foi possível copiar.', true); }
};
window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const t = e.target as HTMLElement | null;
  if (!estado || (estado.status !== 'conectado' && estado.status !== 'montado')) return;
  if (t && t.matches('input, select, textarea')) return;
  const mapa: Record<string, string> = { u: 'unidade', s: 'sync', o: 'opcoes', r: 'registro' };
  const dest = mapa[e.key.toLowerCase()];
  if (dest) irPara(dest);
});

$('lnkWinfsp').onclick = (e: Event) => { e.preventDefault(); api.abrirLink('winfsp'); };
$('lnkMyTg').onclick = (e: Event) => { e.preventDefault(); api.abrirLink('mytg'); };
$('btSalvarChave').onclick = async () => {
  const r = await chamar($('btSalvarChave'), 'salvarChaveApi', { apiId: $('apiId').value, apiHash: $('apiHash').value });
  if (r) { $('apiId').value = ''; $('apiHash').value = ''; toast('Chave salva! Iniciando login...'); }
};
function normalizaTelefone(p: string) {
  let s = String(p || '').trim();
  const temMais = s.startsWith('+') || s.startsWith('00');
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2);
  if (!temMais) { d = d.replace(/^0+/, ''); if (d.length === 10 || d.length === 11) d = '55' + d; }
  // Brasil: tira o 0 antes do DDD (+55 0 92 ...) e confere o formato
  if (d.startsWith('55')) {
    d = '55' + d.slice(2).replace(/^0+/, '');
    const resto = d.slice(2);
    if (resto.length !== 10 && resto.length !== 11) return null;
  }
  if (d.length < 8) return null;
  return '+' + d;
}

const previa = () => { const v = $('tel').value.trim(); const n = normalizaTelefone(v); $('telPrevia').textContent = v ? (n ? 'O código vai para: ' + n : 'Número incompleto: digite DDD + número.') : ''; };
$('tel').addEventListener('input', previa);
document.querySelectorAll<HTMLElement>('.aba').forEach((b) => b.addEventListener('click', () => {
  aba = b.dataset.aba ?? '';
  document.querySelectorAll<HTMLElement>('.aba').forEach((x) => x.classList.toggle('ativo', x === b));
  qrFalhas = 0; clearTimeout(qrRetryT);
  if (aba === 'tel') { api.qrCancelar(); setTimeout(() => $('tel').focus(), 50); }
  else qrPedido = false; // volta a gerar o QR
  if (estado) render(estado);
}));
api.aoErro((m) => {
  toast(m, true);
  const logado = estado && (estado.status === 'conectado' || estado.status === 'montado');
  if (aba === 'qr' && !logado) {
    qrPedido = true;
    clearTimeout(qrRetryT);
    const espera = Math.min(5000 * 2 ** qrFalhas, 30000);
    qrFalhas++;
    qrRetryT = setTimeout(() => { qrPedido = false; if (estado) render(estado); }, espera);
  }
});
$('btCodigo').onclick = async () => {
  const r = await chamar($('btCodigo'), 'enviarCodigo', $('tel').value);
  if (r) { $('dicaCod').textContent = r.viaApp ? 'O código chegou no app do Telegram (conversa "Telegram").' : 'O código foi enviado por SMS.'; setTimeout(() => $('cod').focus(), 50); }
};
$('btVoltarTel').onclick = async () => { aba = 'tel'; await chamar(null, 'cancelarLogin'); };
$('btEntrar').onclick = async () => {
  const r = await chamar($('btEntrar'), 'entrar', $('cod').value);
  if (r && !r.needPassword) toast('Conectado! Montando a unidade...');
  if (r && r.needPassword) setTimeout(() => $('senha').focus(), 50);
};
$('btSenha').onclick = async () => {
  const r = await chamar($('btSenha'), 'senha', $('senha').value);
  $('senha').value = '';
  if (r) toast('Conectado! Montando a unidade...');
};
for (const [inp, bt] of [['apiHash', 'btSalvarChave'], ['tel', 'btCodigo'], ['cod', 'btEntrar'], ['senha', 'btSenha']]) {
  $(inp).addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter') $(bt).click(); });
}

$('btMontar').onclick = async () => {
  toast('Montando a unidade...');
  if (await chamar($('btMontar'), 'montar', $('letra').value)) toast('Unidade montada! Abra o Explorador de Arquivos.');
};
$('btAbrir').onclick = () => api.abrirUnidade();
$('btEnviarPainel').onclick = async () => {
  const r = await chamar($('btEnviarPainel'), 'entalhoEscolher');
  if (r?.enviados) { piscarMascote('sucesso'); toast(`${r.enviados} item(ns) enviado(s) para a unidade.`); }
};
// Permite arrastar arquivos/pastas direto no cartão Spotlight da Unidade
const cardDisco = $('disco');
let discoDrag = 0;
cardDisco.addEventListener('dragenter', (e: DragEvent) => {
  e.preventDefault();
  discoDrag++;
  cardDisco.classList.add('arrastando');
  piscarMascote('surpreso', 2000);
});
cardDisco.addEventListener('dragover', (e: DragEvent) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
cardDisco.addEventListener('dragleave', (e: DragEvent) => {
  e.preventDefault();
  discoDrag = Math.max(0, discoDrag - 1);
  if (discoDrag === 0) cardDisco.classList.remove('arrastando');
});
cardDisco.addEventListener('drop', async (e: DragEvent) => {
  e.preventDefault();
  discoDrag = 0;
  cardDisco.classList.remove('arrastando');
  const paths = Array.from(e.dataTransfer?.files || []).map((f) => (api as any).caminhoArquivo(f)).filter(Boolean);
  if (!paths.length) return;
  const r = await chamar(null, 'entalhoEnviar', paths);
  if (r?.enviados) { piscarMascote('sucesso'); toast(`${r.enviados} item(ns) enviado(s) para a unidade.`); }
});
$('btOutraConta').onclick = () => { qrPedido = false; api.pararReconexao(); };
$('btWinfsp').onclick = async () => { toast('Instalando o WinFsp... confirme a permissão do Windows.'); if (await chamar($('btWinfsp'), 'instalarWinfsp')) toast('WinFsp instalado! A unidade agora aceita arquivos de qualquer tamanho.'); };
$('btDesmontar').onclick = () => chamar($('btDesmontar'), 'desmontar');
$('letra').addEventListener('focus', () => api.letras());
$('letra').addEventListener('change', async () => {
  const nova = $('letra').value;
  if (!nova || trocandoLetra) return;
  const montada = estado && estado.mounted;
  if (montada && montada.letter === nova) return;
  trocandoLetra = true;
  $('letra').disabled = true;
  if (montada) toast(`Trocando unidade para ${nova}:...`);
  try {
    const r = await chamar(null, 'trocarLetra', nova);
    if (r && montada) toast(`Unidade agora montada em ${nova}:!`);
    else if (!r && estado) render(estado);
  } finally {
    trocandoLetra = false;
    $('letra').disabled = false;
  }
});

let estiloEntalhoAtual: 'entalho' | 'ilha' = 'entalho';
function marcarEstiloEntalho(estilo: string) {
  estiloEntalhoAtual = estilo === 'ilha' ? 'ilha' : 'entalho';
  document.querySelectorAll<HTMLElement>('#estiloEntalho .estilo-card').forEach((c) => {
    c.classList.toggle('ativo', c.dataset.estilo === estiloEntalhoAtual);
  });
}
document.querySelectorAll<HTMLElement>('#estiloEntalho .estilo-card').forEach((c) => {
  c.onclick = async () => {
    const novo = c.dataset.estilo === 'ilha' ? 'ilha' : 'entalho';
    marcarEstiloEntalho(novo);
    await chamar(null, 'salvarOpcoes', { entalhoEstilo: novo });
  };
});

function montarEmocoes() {
  const grid = $('emoGrid');
  if (!grid || !Mascote || grid.childElementCount) return;
  for (const item of Mascote.LISTA) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'emo-pill px-3 py-1.5 rounded-full text-xs font-semibold bg-surface2 text-ink border border-white/[0.12] cursor-pointer transition hover:border-white/35';
    b.dataset.emo = item.id;
    b.textContent = item.label;
    b.onclick = async () => {
      marcarEmocao(item.id);
      await chamar(null, 'salvarOpcoes', { emocaoMascote: item.id });
    };
    grid.appendChild(b);
  }
}

function marcarEmocao(id: string) {
  emocaoFixa = id || 'auto';
  const item = Mascote?.LISTA?.find((x: any) => x.id === emocaoFixa);
  if ($('emoBadge')) $('emoBadge').textContent = item ? item.label : 'Auto';
  document.querySelectorAll<HTMLElement>('#emoGrid .emo-pill').forEach((b) => {
    b.classList.toggle('ativo', b.dataset.emo === emocaoFixa);
  });
  atualizarMascotes();
}

async function carregarOpcoes() {
  montarEmocoes();
  const o = await chamar(null, 'opcoes');
  if (!o) return;
  $('optAutoMount').checked = o.autoMount;
  $('optAutoStart').checked = o.autoStart;
  $('optNotif').checked = o.notificacoes !== false;
  $('optEntalho').checked = o.entalho !== false;
  marcarEstiloEntalho(o.entalhoEstilo || 'entalho');
  marcarEmocao(o.emocaoMascote || 'auto');
  $('optCache').value = o.cacheSizeGB;
  $('optMiniaturas').checked = o.miniaturas;
}
$('btSalvarOpc').onclick = async () => {
  if (await chamar($('btSalvarOpc'), 'salvarOpcoes', { autoMount: $('optAutoMount').checked, autoStart: $('optAutoStart').checked, notificacoes: $('optNotif').checked, entalho: $('optEntalho').checked, entalhoEstilo: estiloEntalhoAtual, emocaoMascote: emocaoFixa, cacheSizeGB: Number($('optCache').value), miniaturas: $('optMiniaturas').checked })) {
    piscarMascote('sucesso');
    toast('Opções salvas.');
  }
};
$('btTestarNotif').onclick = () => chamar($('btTestarNotif'), 'testarNotificacao');
$('btBackup').onclick = async () => { if (await chamar($('btBackup'), 'backup')) toast('Índice salvo no canal.'); };
$('btDados').onclick = () => api.abrirDados();
$('btLimparPrevias').onclick = async () => { if (await chamar($('btLimparPrevias'), 'limparPrevias')) toast('Cache de carregamento limpo.'); };
const selVersao = $('selVersao') as HTMLSelectElement;
// carrega a lista ao abrir o seletor (precisa do Telegram; não vale a pena buscar sem pedirem)
selVersao.onfocus = async () => {
  if (selVersao.options.length > 1) return;
  const v: { msgId: number; data: number; rev: number | null }[] | null = await chamar(null, 'versoesIndice');
  for (const x of v || []) {
    const o = document.createElement('option');
    o.value = String(x.msgId);
    o.textContent = new Date(x.data).toLocaleString('pt-BR') + (x.rev ? ` · rev ${x.rev}` : '');
    selVersao.appendChild(o);
  }
};
$('btRestaurar').onclick = async () => {
  if (!selVersao.value) { toast('Escolha uma versão.', true); return; }
  if (!confirm('Restaurar o índice para essa versão? Arquivos criados depois dela somem da unidade (continuam no Telegram e voltam se você restaurar uma versão mais nova).')) return;
  if (await chamar($('btRestaurar') as HTMLButtonElement, 'restaurarIndice', Number(selVersao.value))) {
    toast('Índice restaurado.');
    selVersao.length = 1; // a lista mudou: o backup novo entra quando salvar
  }
};
$('btEsvaziarLixeira').onclick = async () => {
  if (!confirm('Esvaziar a lixeira? Os arquivos dela serão apagados do Telegram para sempre.')) return;
  const n = await chamar($('btEsvaziarLixeira') as HTMLButtonElement, 'esvaziarLixeira');
  if (n !== null) toast(n ? `${n} item(ns) apagado(s) de vez.` : 'A lixeira já estava vazia.');
};
$('btSair').onclick = async () => {
  if (!confirm('Sair da conta? A unidade será desmontada. Os arquivos continuam no canal do Telegram.')) return;
  await chamar($('btSair'), 'sair');
};

// ---------- sincronização ----------
let conversas: any[] | null = null;
const quando = (t?: number) => (t ? new Date(t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
function renderSync(sy: any) {
  if (!sy) return;
  const st = $('syncStatus');
  if (sy.rodando) {
    const p = sy.progresso;
    st.textContent = p ? `Sincronizando "${p.conversa}"... ${p.vistos} verificados, ${p.novos} novos` : 'Sincronizando...';
  } else if (sy.ultimo) st.textContent = `Última sincronização: ${quando(sy.ultimo)} · ${sy.marcadas} conversa(s) marcada(s)`;
  else st.textContent = sy.marcadas ? `${sy.marcadas} conversa(s) marcada(s). Clique em Sincronizar agora.` : 'Ainda não sincronizado. Marque as conversas abaixo e clique em Sincronizar agora.';
  $('syncBarra').classList.toggle('oculto', !sy.rodando);
  $('btSincronizar').disabled = !!sy.rodando;
  if (document.activeElement !== $('optSyncAuto')) $('optSyncAuto').checked = sy.auto;
  if ($('cntConv')) $('cntConv').textContent = String(sy.marcadas || 0);
  if ($('cntPastas')) $('cntPastas').textContent = String((sy.pastas || []).length);
  desenharPastas(sy.pastas || []);
}
let pastasAssin = '';
function desenharPastas(lista: any[]) {
  const assin = JSON.stringify(lista);
  if (assin === pastasAssin) return;
  pastasAssin = assin;
  const el = $('listaPastas');
  if (!lista.length) { el.innerHTML = '<p class="vazio">Nenhuma pasta ainda. Crie uma pasta na unidade ou um canal privado no Telegram.</p>'; return; }
  el.innerHTML = '';
  for (const p of lista) {
    const row = document.createElement('div');
    row.className = 'conv';
    row.innerHTML = '<span class="t"></span><span class="tag"></span>';
    row.querySelector('.t')!.textContent = p.path.slice(1) + (p.title && p.title !== p.path.slice(1) ? `  (canal "${p.title}")` : '');
    row.querySelector('.tag')!.textContent = p.apagado ? 'canal apagado no Telegram' : p.off ? 'fora da unidade' : `${p.arquivos} arquivo(s) · sincronizada`;
    if (p.off && !p.apagado) {
      const b = document.createElement('button');
      b.className = 'sec'; b.textContent = 'Trazer de volta';
      b.onclick = async () => { if (await chamar(b, 'reativarPasta', p.chave)) toast('Pasta de volta na unidade. Os arquivos vão aparecendo.'); };
      row.appendChild(b);
    }
    el.appendChild(row);
  }
}
const rotulo = { salvas: 'Mensagens Salvas', canal: 'Canal', grupo: 'Grupo' };
function desenharConversas() {
  const lista = $('listaConv');
  const f = $('filtroConv').value.trim().toLowerCase();
  lista.innerHTML = '';
  const mostrar = (conversas || []).filter((c) => !f || c.title.toLowerCase().includes(f));
  if (!mostrar.length) { lista.innerHTML = '<p class="vazio">Nenhuma conversa encontrada.</p>'; return; }
  for (const c of mostrar) {
    const el = document.createElement('label');
    el.className = 'conv';
    el.innerHTML = '<input type="checkbox"><span class="t"></span><span class="tag"></span>';
    el.querySelector('input')!.checked = c.on;
    el.querySelector('input')!.onchange = (e) => { c.on = (e.target as HTMLInputElement).checked; };
    el.querySelector('.t')!.textContent = c.title;
    el.querySelector('.tag')!.textContent = [rotulo[c.kind as keyof typeof rotulo], c.kind !== 'salvas' && c.criador ? 'seu' : '', c.jaSincronizada ? 'sincronizada' : ''].filter(Boolean).join(' · ');
    lista.appendChild(el);
  }
}
async function carregarConversas() {
  $('listaConv').innerHTML = '<p class="vazio">Carregando suas conversas...</p>';
  const r = await chamar(null, 'conversas');
  if (!r) { $('listaConv').innerHTML = '<p class="vazio">Não consegui carregar as conversas.</p>'; return; }
  conversas = r;
  desenharConversas();
}
const escolha = () => (conversas || []).map(({ key, title, kind, ref, on }) => ({ key, title, kind, ref, on }));
$('filtroConv').addEventListener('input', () => conversas && desenharConversas());
$('btMarcarMeus').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = c.kind === 'salvas' || c.criador; }); desenharConversas(); };
$('btDesmarcar').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = false; }); desenharConversas(); };
$('btSalvarConv').onclick = async () => { if (conversas && await chamar($('btSalvarConv'), 'salvarSync', { conversas: escolha() })) toast('Escolha salva.'); };
$('optSyncAuto').onchange = () => chamar(null, 'salvarSync', { conversas: [], auto: $('optSyncAuto').checked });
$('btSincronizar').onclick = async () => {
  if (conversas && !(await chamar($('btSincronizar'), 'salvarSync', { conversas: escolha() }))) return;
  if (conversas && !conversas.some((c) => c.on)) return toast('Marque pelo menos uma conversa.', true);
  if (await chamar($('btSincronizar'), 'sincronizar')) toast('Sincronizando... os arquivos vão aparecendo na pasta Telegram da unidade.');
};
$('btBuscar').onclick = async () => {
  const r = await chamar($('btBuscar'), 'buscarMudancas');
  if (r !== null) toast(r === true ? 'Mudanças do outro computador aplicadas.' : 'Já está tudo igual.');
};

document.querySelectorAll<HTMLElement>('#opcAbas .opt-tab').forEach((t) => {
  t.onclick = () => {
    const mapa: Record<string, string> = { geral: 'opcGeral', aparencia: 'opcAparencia', perf: 'opcPerf', conta: 'opcConta' };
    const alvo = t.dataset.opcAba || 'geral';
    document.querySelectorAll<HTMLElement>('#opcAbas .opt-tab').forEach((x) => x.classList.toggle('ativo', x === t));
    for (const [k, id] of Object.entries(mapa)) $(id).classList.toggle('oculto', k !== alvo);
  };
});

document.querySelectorAll<HTMLElement>('#syncAbas .sync-tab').forEach((t) => {
  t.onclick = () => {
    const alvo = t.dataset.syncAba === 'pastas' ? 'pastas' : 'conv';
    document.querySelectorAll<HTMLElement>('#syncAbas .sync-tab').forEach((x) => x.classList.toggle('ativo', x === t));
    $('painelConv').classList.toggle('oculto', alvo !== 'conv');
    $('painelPastas').classList.toggle('oculto', alvo !== 'pastas');
  };
});

api.aoMudarEstado(render);
chamar(null, 'opcoes').then((o) => { if (o?.emocaoMascote) marcarEmocao(o.emocaoMascote); else atualizarMascotes(); });
chamar(null, 'estado').then((s) => s && render(s));
})();
