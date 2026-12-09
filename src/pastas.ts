// Pastas = canais privados.
//  - Cada pasta criada na raiz da unidade (menos \Telegram) ganha um canal privado com o mesmo nome;
//    os arquivos dessa pasta (e subpastas) vão para esse canal.
//  - Cada canal privado seu (inclusive criado pelo celular) vira uma pasta na unidade; o que for
//    enviado no canal aparece na pasta, e o que for apagado no canal some da pasta.
//  - Renomear a pasta renomeia o canal (e vice-versa).
//  - Apagar a pasta inteira só tira ela da unidade: o canal e os arquivos continuam no Telegram
//    (proteção contra perda). Dá para trazer de volta na aba Sincronizar.
// Tudo fica no índice (meta.pastas), então os outros computadores recebem junto.
import path from 'path';
import { keyOf, parentOf, baseOf, norm, LIXEIRA, type IndexStore } from './index-store';
import { nomeSeguro, chaveDaParte, PASTA_RAIZ } from './sync';
import type { TelegramStorage } from './telegram';
import type { ChatRef, FileNode, Part, PastaCanal } from './types';

const ESPERA_LEGENDA = 10 * 60 * 1000; // arquivos enviados pela unidade de outro PC: espera o índice dele chegar
const tag = (pt: Part): string => chaveDaParte(pt) || 'tdc:' + pt.msgId;

/** O que as pastas usam do Telegram (os testes passam um falso). */
export type TelegramPastas = Pick<TelegramStorage, 'criarCanal' | 'renomearCanal' | 'encaminhar' | 'meusCanais' | 'canalExiste' | 'varrerCanal' | 'mensagensExistem'>;

/** O que as pastas usam do Engine. */
export interface MotorPastas {
  index: IndexStore;
  tg: TelegramPastas | null;
  log: (...a: unknown[]) => void;
  apagarOrfas(partes: Part[]): Promise<void>;
}

export interface ItemListaPasta { chave: string; path: string; title: string; off: boolean; apagado: boolean; arquivos: number }

type RefCanal = PastaCanal['ref'];

class Pastas {
  e: MotorPastas;
  pendentes = new Set<string>();
  _criando = new Map<string, Promise<PastaCanal>>();
  _timer: NodeJS.Timeout | undefined;
  private _listaRev = -1;
  private _listaRoot: unknown = null;
  private _listaCache: ItemListaPasta[] = [];

  constructor(engine: MotorPastas) {
    this.e = engine;
  }

  get index(): IndexStore { return this.e.index; }
  get tg(): TelegramPastas {
    if (!this.e.tg) throw new Error('Conecte ao Telegram primeiro.');
    return this.e.tg;
  }
  log(...a: unknown[]): void { this.e.log(...a); }

  mapa(): Record<string, PastaCanal> { const m = this.index.meta; if (!m.pastas || typeof m.pastas !== 'object') m.pastas = {}; return m.pastas; }

  /** Pasta da raiz que contém p ("/Fotos/2024/a.jpg" -> "/Fotos"); null para a raiz e para \Telegram. */
  topo(p: string): string | null {
    const n = norm(p);
    const seg = n.split('/')[1];
    if (!seg) return null;
    const t = '/' + seg;
    if (keyOf(t) === keyOf(PASTA_RAIZ) || keyOf(t) === keyOf(LIXEIRA)) return null; // não viram canal
    return t;
  }

  entrada(top: string | null): PastaCanal | null { return top ? this.mapa()[keyOf(top)] || null : null; }
  porCanal(id: string): PastaCanal | null { return Object.values(this.mapa()).find((x) => x.ref && String(x.ref.id) === String(id)) || null; }

  /** Canal onde guardar um arquivo novo em p (null = canal principal do x-Disk). Cria o canal se precisar. */
  async canalPara(p: string): Promise<ChatRef | null> {
    const top = this.topo(p);
    if (!top || norm(p) === top) return null;
    const node = this.index.get(top);
    if (!node || node.type !== 'dir') return null;
    const e = this.entrada(top);
    if (e && !e.off) return e.ref;
    return (await this._criar(top)).ref;
  }

  _criar(top: string): Promise<PastaCanal> {
    const k = keyOf(top);
    const emAndamento = this._criando.get(k);
    if (emAndamento) return emAndamento;
    const pr = (async () => {
      const antiga = this.mapa()[k];
      if (antiga && antiga.off) { // a pasta voltou: reaproveita o canal antigo
        antiga.off = false; antiga.at = Date.now(); antiga.lastId = 0;
        this.index.changed();
        this.log(`Pasta "${baseOf(top)}" ligada de novo ao canal "${antiga.title}".`);
        return antiga;
      }
      const titulo = baseOf(top);
      const ref = await this.tg.criarCanal(titulo);
      const e: PastaCanal = { path: top, title: titulo, ref, lastId: 0, at: Date.now() };
      this.mapa()[k] = e;
      this.index.changed();
      this.log(`Canal privado "${titulo}" criado para a pasta ${top}.`);
      return e;
    })().finally(() => this._criando.delete(k));
    this._criando.set(k, pr);
    return pr;
  }

  // ---------- ganchos da unidade (webdav) ----------
  aoCriarPasta(p: string): void { const t = this.topo(p); if (t) { this.pendentes.add(t); this._agendar(); } }

  aoMover(from: string, to: string, copia: boolean): void {
    const deTop = this.topo(from), paraTop = this.topo(to);
    const e = this.entrada(deTop);
    if (!copia && e && norm(from) === deTop) {
      if (paraTop && norm(to) === paraTop) { // pasta da raiz renomeada -> renomeia o canal
        const mapa = this.mapa();
        const pk = keyOf(paraTop);
        const antiga = mapa[pk];
        if (antiga && antiga !== e) mapa[`${pk}#${antiga.ref.id}`] = antiga;
        delete mapa[keyOf(deTop)];
        const novoTitulo = baseOf(paraTop);
        e.path = paraTop; e.at = Date.now();
        mapa[pk] = e;
        this.index.changed();
        if (!e.off) {
          this.tg.renomearCanal(e.ref, novoTitulo)
            .then(() => { e.title = novoTitulo; this.index.changed(); this.log(`Canal renomeado para "${novoTitulo}".`); })
            .catch((x: { errorMessage?: string; message?: string }) => this.log('Não consegui renomear o canal:', x.errorMessage || x.message));
        }
        return;
      }
      // a pasta deixou de ser da raiz: o canal fica guardado (desligado)
      e.off = true; e.at = Date.now(); this.index.changed();
    }
    if (paraTop) { this.pendentes.add(paraTop); this._agendar(); }
  }

  /** Antes de apagar p. Retorna true se as mensagens NÃO devem ser apagadas (pasta-canal inteira). */
  antesDeApagar(p: string): boolean {
    const top = this.topo(p);
    const e = this.entrada(top);
    if (!e || !top || norm(p) !== top || e.off) return false;
    e.off = true; e.at = Date.now();
    this.index.changed();
    this.log(`Pasta "${baseOf(top)}" tirada da unidade. O canal "${e.title}" e os arquivos continuam no Telegram (dá para trazer de volta na aba Sincronizar).`);
    return true;
  }

  _agendar(): void {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.processarPendentes().catch((x: { errorMessage?: string; message?: string }) => this.log('Pastas:', x.errorMessage || x.message)), 8000);
  }

  limpar(): void {
    clearTimeout(this._timer);
    this._timer = undefined;
    this.pendentes.clear();
    this._listaRev = -1;
    this._listaRoot = null;
    this._listaCache = [];
  }

  /** Cria canais das pastas novas e move para o canal certo os arquivos que mudaram de pasta. */
  async processarPendentes(): Promise<void> {
    for (const top of [...this.pendentes]) {
      try {
        const node = this.index.get(top);
        if (!node || node.type !== 'dir') { this.pendentes.delete(top); continue; }
        const e = this.entrada(top);
        const ref = e && !e.off ? e.ref : (await this._criar(top)).ref;
        await this.realocar(top, ref);
        this.pendentes.delete(top);
      } catch (x) {
        const err = x as { errorMessage?: string; message?: string };
        this.log(`Pastas (${top}):`, err.errorMessage || err.message);
      }
    }
  }

  /** Arquivos da pasta que estão em outro canal são encaminhados para o canal da pasta (sem reenviar). */
  async realocar(top: string, ref: RefCanal): Promise<void> {
    const grupos = new Map<string, { path: string; i: number; part: Part }[]>(); // origem -> arquivos
    const walk = (k: string): void => {
      for (const ck of this.index.children.get(k) || []) {
        const n = this.index.nodes.get(ck);
        if (!n) continue;
        if (n.type === 'dir') { walk(ck); continue; }
        (n.parts || []).forEach((pt, i) => {
          if (pt.chat && pt.chat.type === 'channel' && String(pt.chat.id) === String(ref.id)) return;
          const og = pt.chat ? JSON.stringify(pt.chat) : 'tdc';
          if (!grupos.has(og)) grupos.set(og, []);
          grupos.get(og)!.push({ path: n.path, i, part: pt });
        });
      }
    };
    walk(keyOf(top));
    let movidos = 0;
    for (const [og, itens] of grupos) {
      const de = og === 'tdc' ? null : JSON.parse(og) as ChatRef;
      for (let a = 0; a < itens.length; a += 100) {
        const lote = itens.slice(a, a + 100);
        let novos: (number | null)[];
        try { novos = await this.tg.encaminhar(de, lote.map((x) => x.part.msgId), ref); }
        catch (x) { const err = x as { errorMessage?: string; message?: string }; this.log('Não consegui levar arquivos para o canal da pasta:', err.errorMessage || err.message); continue; }
        const antigos: Part[] = [];
        const descartar: Part[] = [];
        let mudouLote = 0;
        lote.forEach((x, j) => {
          const novo = novos[j];
          if (!novo) return;
          const atual = this.index.get(x.path);
          if (!atual || atual.type !== 'file') {
            descartar.push({ msgId: novo, size: x.part.size, chat: ref, dono: true });
            return;
          }
          const velho = atual.parts?.[x.i];
          if (!velho || tag(velho) !== tag(x.part)) {
            descartar.push({ msgId: novo, size: x.part.size, chat: ref, dono: true });
            return;
          }
          antigos.push(velho);
          atual.parts[x.i] = { ...velho, msgId: novo, chat: ref, dono: true };
          movidos++;
          mudouLote++;
        });
        if (mudouLote) this.index.changed();
        const paraApagar = [...antigos, ...descartar];
        if (paraApagar.length) await this.e.apagarOrfas(paraApagar);
      }
    }
    if (movidos) this.log(`${movidos} arquivo(s) guardado(s) no canal da pasta ${top}.`);
  }

  // ---------- canais criados no celular ----------
  /** Procura canais privados seus: novos viram pasta; renomeados renomeiam a pasta; apagados somem da unidade. */
  async detectar(): Promise<void> {
    const canais = await this.tg.meusCanais();
    const chats = this.index.meta.sync?.chats || {};
    const vistos = new Set<string>();
    for (const c of canais) {
      vistos.add(String(c.id));
      const e = this.porCanal(c.id);
      if (e) {
        if (e.off || c.title === e.title) continue;
        const novo = '/' + nomeSeguro(c.title, 'Canal');
        if (keyOf(novo) !== keyOf(e.path) && !this.index.get(novo) && this.index.get(e.path)) {
          this.index.move(e.path, novo);
          delete this.mapa()[keyOf(e.path)];
          this.mapa()[keyOf(novo)] = e;
          this.log(`Canal renomeado no Telegram: pasta ${e.path} agora é ${novo}.`);
          e.path = novo;
        }
        e.title = c.title; e.at = Date.now();
        this.index.changed();
        continue;
      }
      if (chats['c' + c.id] && chats['c' + c.id]!.on) continue; // já vem pela aba Sincronizar (\Telegram)
      let p = '/' + nomeSeguro(c.title, 'Canal');
      const existente = this.index.get(p);
      if (existente && existente.type !== 'dir') continue;
      const ocupada = this.entrada(p);
      if (ocupada && !ocupada.off) { p = p + ' (canal)'; if (this.index.get(p) || this.entrada(p)) continue; }
      this.index.mkdirp(p, true);
      this.mapa()[keyOf(p)] = { path: this.index.get(p)!.path, title: c.title, ref: { type: 'channel', id: String(c.id), hash: String(c.hash) }, lastId: 0, at: Date.now() };
      this.index.changed();
      this.log(`Canal privado "${c.title}" encontrado: virou a pasta ${p} na unidade.`);
    }
    // canais apagados no Telegram
    for (const e of Object.values(this.mapa())) {
      if (e.off || vistos.has(String(e.ref.id))) continue;
      if (await this.tg.canalExiste(e.ref)) continue;
      e.off = true; e.apagado = true; e.at = Date.now();
      if (this.index.get(e.path)) this.index.remove(e.path);
      this.index.changed();
      this.log(`O canal "${e.title}" foi apagado no Telegram: a pasta ${e.path} saiu da unidade.`);
    }
  }

  /** Traz para as pastas o que foi enviado direto nos canais (pelo celular, por exemplo). */
  async importar(): Promise<number> {
    const conhecidas = new Set<string>();
    for (const n of this.index.nodes.values()) if (n.type === 'file') for (const pt of n.parts || []) conhecidas.add(tag(pt));
    let total = 0;
    for (const e of Object.values(this.mapa())) {
      if (e.off) continue;
      if (!this.index.get(e.path)) this.index.mkdirp(e.path, true);
      const ck = 'c' + e.ref.id;
      let maior = e.lastId || 0, novos = 0, menorAdiado = Infinity;
      for await (const { msg, info } of this.tg.varrerCanal(e.ref, e.lastId || 0)) {
        maior = Math.max(maior, msg.id);
        if (!info || conhecidas.has(ck + ':' + msg.id)) continue;
        const legenda = String(msg.message || '');
        let destino = `${e.path}/${nomeSeguro(info.name, 'arquivo_' + msg.id)}`;
        if (legenda.startsWith('📁 ')) {
          // enviado pela unidade (talvez em outro PC): espera o índice de lá; depois recupera no caminho original
          if (/\(parte \d+\/\d+\)$/.test(legenda)) continue;
          if (Date.now() - (msg.date || 0) * 1000 < ESPERA_LEGENDA) { menorAdiado = Math.min(menorAdiado, msg.id); continue; }
          const orig = norm(legenda.slice(2).trim());
          const rel = orig.split('/').slice(2).join('/');
          if (rel) destino = `${e.path}/${rel.split('/').map((s) => nomeSeguro(s)).join('/')}`;
        }
        const dir = parentOf(destino);
        const dn = this.index.get(dir);
        if (dn && dn.type !== 'dir') continue;
        this.index.mkdirp(dir, true);
        let p = destino;
        if (this.index.get(p)) { const ext = path.posix.extname(p); const b = p.slice(0, p.length - ext.length); for (let i = 2; this.index.get(p); i++) p = `${b} (${i})${ext}`; }
        const parte: Part = { msgId: msg.id, size: info.size, chat: e.ref, dono: true };
        if (info.thumb) parte.thumb = info.thumb;
        this.index.putFile(p, { size: info.size, parts: [parte], mtime: (msg.date || 0) * 1000 || Date.now() });
        conhecidas.add(ck + ':' + msg.id);
        novos++; total++;
      }
      if (menorAdiado !== Infinity) maior = Math.max(e.lastId || 0, Math.min(maior, menorAdiado - 1));
      if (maior !== e.lastId) { e.lastId = maior; this.index.changed(); }
      if (novos) this.log(`Canal "${e.title}": ${novos} arquivo(s) novo(s) na pasta ${e.path}.`);
    }
    return total;
  }

  /** Arquivos apagados direto no canal (pelo celular) somem da pasta. */
  async verificarApagados(): Promise<void> {
    for (const e of Object.values(this.mapa())) {
      if (e.off) continue;
      const itens: { n: FileNode; id: number }[] = [];
      const walk = (k: string): void => {
        for (const ck of this.index.children.get(k) || []) {
          const n = this.index.nodes.get(ck);
          if (!n) continue;
          if (n.type === 'dir') walk(ck);
          else for (const pt of n.parts || []) if (pt.chat && String(pt.chat.id) === String(e.ref.id)) itens.push({ n, id: pt.msgId });
        }
      };
      walk(keyOf(e.path));
      const sumiram = new Set<string>();
      for (let a = 0; a < itens.length; a += 100) {
        const lote = itens.slice(a, a + 100);
        const existe = await this.tg.mensagensExistem(e.ref, lote.map((x) => x.id));
        lote.forEach((x, j) => { if (!existe[j]) sumiram.add(x.n.path); });
      }
      for (const p of sumiram) {
        if (!this.index.get(p)) continue;
        const restos = this.index.remove(p);
        await this.e.apagarOrfas(restos.filter((pt) => !(pt.chat && String(pt.chat.id) === String(e.ref.id))));
      }
      if (sumiram.size) this.log(`Canal "${e.title}": ${sumiram.size} arquivo(s) apagado(s) no Telegram saíram da pasta.`);
    }
  }

  /** Traz de volta uma pasta que foi tirada da unidade. */
  reativar(chave: string): PastaCanal {
    const e = Object.hasOwn(this.mapa(), String(chave)) ? this.mapa()[chave] : null; // chave vem da tela: nada de __proto__
    if (!e) throw new Error('Pasta não encontrada.');
    if (e.apagado) throw new Error('Esse canal foi apagado no Telegram.');
    const p = e.path;
    if (this.index.get(p) && this.entrada(p) !== e) throw new Error(`Já existe outra pasta ${p}. Renomeie ela primeiro.`);
    e.off = false; e.lastId = 0; e.at = Date.now();
    this.index.mkdirp(p, true);
    this.index.changed();
    return e;
  }

  lista(): ItemListaPasta[] {
    const root = this.index.get('/');
    if (this._listaRev === this.index.rev && this._listaRoot === root) return this._listaCache;
    const contagens = new Map<string, number>();
    for (const n of this.index.nodes.values()) {
      if (n.type !== 'file') continue;
      const top = this.topo(n.path);
      if (top) {
        const tk = keyOf(top);
        contagens.set(tk, (contagens.get(tk) || 0) + 1);
      }
    }
    this._listaCache = Object.entries(this.mapa()).map(([k, e]) => ({
      chave: k, path: e.path, title: e.title, off: !!e.off, apagado: !!e.apagado,
      arquivos: e.off ? 0 : (contagens.get(keyOf(e.path)) || 0),
    })).sort((a, b) => a.path.localeCompare(b.path, 'pt-BR'));
    this._listaRev = this.index.rev;
    this._listaRoot = root;
    return this._listaCache;
  }
}

export { Pastas, tag };
