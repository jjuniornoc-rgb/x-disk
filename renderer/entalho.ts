// Interface do Entalho flutuante no topo da tela (Dynamic Island do x-Disk).
(() => {
const $ = (id: string) => document.getElementById(id) as any;
const api = (window as any).api;
const Mascote = (window as any).Mascote;

let estado: any = null;
let uploadLocal: { ativo: boolean; atual: number; total: number; nome: string; erro?: string } | null = null;
let aberta = false;
let invisivel = true;
let arrastando = false;
let dragDepth = 0;
let emocaoFixa = 'auto';
let emocaoTemp: string | null = null;
let emocaoTempTimer: any = null;

function piscarEmocao(em: string, ms = 3500) {
  emocaoTemp = em;
  clearTimeout(emocaoTempTimer);
  emocaoTempTimer = setTimeout(() => { emocaoTemp = null; render(); }, ms);
  render();
}

function fmt(b: number): string {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = b;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

function aplicarAberta(v: boolean) {
  aberta = v;
  $('ilha').classList.toggle('aberta', v);
}

function aplicarVisivel(v: boolean) {
  const el = $('ilha');
  if (v) {
    requestAnimationFrame(() => el.classList.add('visivel'));
  } else {
    el.classList.remove('visivel');
  }
}

function aplicarEstilo(estilo: string) {
  $('ilha').classList.toggle('modo-ilha', estilo === 'ilha');
}

function definirAberta(v: boolean) {
  if (v === aberta) return;
  aplicarAberta(v);
  api.entalhoExpandir(v);
}

function atualizarBotaoInvisivel() {
  const b = $('btInvisivel');
  b.classList.toggle('ativo', invisivel);
  b.title = invisivel
    ? 'Entalho invisível (ligado) — some quando parado e aparece ao encostar o mouse no topo. Clique para fixar.'
    : 'Entalho invisível (desligado) — sempre visível no topo. Clique para ocultar quando parado.';
}

function render() {
  const s = estado;
  const m = s?.mounted;
  const logado = s && (s.status === 'conectado' || s.status === 'montado');
  const ativ = s?.activity?.[0];
  const ocup = !!(uploadLocal?.ativo || ativ || s?.sync?.rodando);

  for (const el of [$('ponto'), $('pontoExp')]) {
    if (!el) continue;
    el.classList.toggle('alerta', !!s?.semRede);
    el.classList.toggle('ativo', !s?.semRede && ocup);
    el.classList.toggle('ok', !s?.semRede && !ocup && !!m);
  }
  $('ilha').classList.toggle('ocupada', ocup);
  if (Mascote) {
    const em = Mascote.resolverDeEstado(s, { arrastando, uploadAtivo: !!uploadLocal?.ativo, temp: emocaoTemp, fixa: emocaoFixa });
    Mascote.aplicar('.mascote-slot', em);
  }

  if (arrastando) {
    $('rotulo').textContent = m ? `Solte para ${m.letter}:` : 'Solte para enviar';
  } else if (uploadLocal?.ativo) {
    $('rotulo').textContent = `Enviando ${uploadLocal.atual}/${uploadLocal.total}`;
  } else if (ativ) {
    $('rotulo').textContent = ativ.type === 'enviando' ? 'Enviando…' : 'Baixando…';
  } else if (s?.sync?.rodando) {
    $('rotulo').textContent = 'Sincronizando…';
  } else {
    $('rotulo').textContent = '';
  }

  $('expTitulo').textContent = m ? `x-Disk (${m.letter}:)` : 'x-Disk';
  $('expSub').textContent = m ? `· ${fmt(s.stats?.bytes || 0)} · ilimitado` : (logado ? '· Desmontado' : '· Desconectado');
  if ($('expEstado')) {
    $('expEstado').textContent = s?.semRede ? 'Sem conexão' : ocup ? 'Trabalhando…' : m ? 'Pronto para usar' : (logado ? 'Unidade parada' : 'Não conectado');
  }
  if ($('expDetalhe')) {
    $('expDetalhe').textContent = s?.semRede
      ? 'Reconectando em segundo plano'
      : m
        ? (m.mode === 'rclone' ? 'Modo completo ativo' : 'Modo nativo ativo')
        : (logado ? 'Clique no botão de energia para montar' : 'Abra o painel para entrar');
  }

  $('dropTitulo').textContent = arrastando ? (m ? `Soltar em ${m.letter}:\\` : 'Solte aqui') : 'Solte aqui';
  $('dropSub').textContent = m ? `Arquivos ou pastas → ${m.letter}:\\` : 'Monte a unidade para enviar';

  const box = $('boxAtiv');
  const barra = $('ativBarra');
  if (uploadLocal?.ativo) {
    box.classList.remove('oculto');
    $('ativNome').textContent = `Enviando: ${uploadLocal.nome}`;
    $('ativPct').textContent = `${uploadLocal.atual}/${uploadLocal.total}`;
    barra.classList.remove('anda');
    barra.style.width = `${Math.max(12, Math.round((uploadLocal.atual / Math.max(1, uploadLocal.total)) * 100))}%`;
  } else if (ativ) {
    box.classList.remove('oculto');
    $('ativNome').textContent = `${ativ.type === 'enviando' ? 'Enviando' : 'Baixando'}: ${ativ.name || ''}`;
    const pct = ativ.total ? Math.round((ativ.done / ativ.total) * 100) : 0;
    $('ativPct').textContent = ativ.total ? `${pct}%` : '';
    barra.classList.toggle('anda', !ativ.total);
    barra.style.width = ativ.total ? `${pct}%` : '';
  } else if (s?.sync?.rodando) {
    box.classList.remove('oculto');
    $('ativNome').textContent = 'Sincronizando conversas do Telegram…';
    $('ativPct').textContent = '';
    barra.classList.add('anda');
    barra.style.width = '';
  } else {
    box.classList.add('oculto');
  }

  $('btAbrirUnidade').textContent = m ? `Abrir ${m.letter}:` : 'Abrir disco';
  $('btAbrirUnidade').disabled = !m;
  $('btSync').disabled = !logado || !!s?.sync?.rodando;
  $('btToggleMount').title = m ? `Desmontar ${m.letter}:` : 'Montar unidade';
  $('btToggleMount').classList.toggle('ativo', !!m);
  $('btToggleMount').disabled = !logado;
}

const ilha = $('ilha');
$('compacto').addEventListener('click', () => definirAberta(true));

// Drag & Drop de arquivos e pastas direto no entalho
window.addEventListener('dragenter', (e: DragEvent) => {
  e.preventDefault();
  dragDepth++;
  arrastando = true;
  ilha.classList.add('arrastando');
  definirAberta(true);
  render();
});
window.addEventListener('dragover', (e: DragEvent) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', (e: DragEvent) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    arrastando = false;
    ilha.classList.remove('arrastando');
    render();
  }
});
window.addEventListener('drop', async (e: DragEvent) => {
  e.preventDefault();
  dragDepth = 0;
  arrastando = false;
  ilha.classList.remove('arrastando');
  const files = Array.from(e.dataTransfer?.files || []);
  const paths = files.map((f) => api.caminhoArquivo(f)).filter(Boolean);
  render();
  if (paths.length) await api.entalhoEnviar(paths);
});

$('dropzone').addEventListener('click', () => api.entalhoEscolher());
$('btInvisivel').addEventListener('click', () => api.entalhoAlternarInvisivel());
$('btAbrirApp').addEventListener('click', () => api.entalhoAbrirApp());
$('btAbrirUnidade').addEventListener('click', () => api.abrirUnidade());
$('btSync').addEventListener('click', () => api.sincronizar());
$('btToggleMount').addEventListener('click', () => {
  if (estado?.mounted) api.desmontar();
  else api.montar();
});

api.aoMudarEstado((s: any) => { estado = s; render(); });
api.aoProgressoEntalho((p: any) => {
  const acabou = uploadLocal?.ativo && p && !p.ativo;
  uploadLocal = p;
  if (acabou) piscarEmocao(p.erro ? 'bravo' : 'sucesso', 4000);
  else render();
});
api.aoModoEntalho((m: any) => {
  if (!m) return;
  if (typeof m.estilo === 'string') aplicarEstilo(m.estilo);
  if (typeof m.emocao === 'string') { emocaoFixa = m.emocao; render(); }
  if (typeof m.aberta === 'boolean') aplicarAberta(m.aberta);
  if (typeof m.visivel === 'boolean') aplicarVisivel(m.visivel);
  if (typeof m.invisivel === 'boolean') { invisivel = m.invisivel; atualizarBotaoInvisivel(); }
});
atualizarBotaoInvisivel();
render();
api.estado().then((r: any) => { if (r?.ok) { estado = r.data; render(); } });
})();
