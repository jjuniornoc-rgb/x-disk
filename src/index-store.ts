// Índice da unidade: árvore de pastas/arquivos -> mensagens do Telegram.
// Guardado em JSON local e com backup no próprio canal (ver telegram.ts).
import fs from 'fs';
import path from 'path';
import { erro, type DirNode, type FileNode, type IndexJSON, type IndexMeta, type IndexNode, type Part } from './types';

function norm(p?: string | null): string {
  p = String(p || '/').replace(/\\/g, '/');
  const parts: string[] = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return '/' + parts.join('/');
}
const LIXEIRA = '/Lixeira';
const keyOf = (p: string): string => norm(p).toLowerCase(); // Windows: nomes sem diferenciar maiúsculas
const parentOf = (p: string): string => { const n = norm(p); const i = n.lastIndexOf('/'); return i <= 0 ? '/' : n.slice(0, i); };
const baseOf = (p: string): string => { const n = norm(p); return n.slice(n.lastIndexOf('/') + 1); };
/** a é b ou está dentro de b (tudo está dentro da raiz). */
const dentro = (a: string, b: string): boolean => keyOf(b) === '/' || (keyOf(a) + '/').startsWith(keyOf(b) + '/');
/** Identifica a mensagem de uma parte: "tdc:12" (canal principal), "c123:45" (canal), "self:9" (Mensagens Salvas)... */
const tagParte = (pt: Part): string => (pt.chat ? (pt.chat.type === 'self' ? 'self' : (pt.chat.type === 'channel' ? 'c' : pt.chat.type === 'chat' ? 'g' : 'u') + pt.chat.id) + ':' + pt.msgId : 'tdc:' + pt.msgId);

/** Gera caminho irmão livre com sufixo (conflito) preservando extensão. */
function caminhoConflito(p: string, existe: (c: string) => boolean): string {
  const ext = path.posix.extname(p);
  const b = p.slice(0, p.length - ext.length);
  for (let i = 1; ; i++) {
    const c = `${b} (conflito${i > 1 ? ' ' + i : ''})${ext}`;
    if (!existe(c)) return c;
  }
}

class IndexStore {
  file: string;
  nodes = new Map<string, IndexNode>(); // key -> node
  children = new Map<string, Set<string>>(); // key da pasta -> Set(key filho)
  rev = 0;
  meta: IndexMeta = {};
  onChange: (() => void) | null = null;
  onError: ((err: unknown) => void) | null = null;
  private _saveTimer: NodeJS.Timeout | undefined;
  private _saveRetries = 0;

  constructor(file: string) {
    this.file = file;
    this._reset();
  }

  _reset(): void {
    this.nodes.clear(); this.children.clear();
    this.meta = {};
    const now = Date.now();
    this.nodes.set('/', { path: '/', type: 'dir', mtime: now, ctime: now });
    this.children.set('/', new Set());
  }

  load(): boolean {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8')) as IndexJSON;
      this.fromJSON(data);
      return true;
    } catch { return false; }
  }

  fromJSON(data: IndexJSON): void {
    this._reset();
    this.rev = data.rev || 0;
    this.meta = data.meta && typeof data.meta === 'object' ? data.meta : {};
    const list = (data.nodes || []).slice().sort((a, b) => norm(a.path).length - norm(b.path).length);
    for (const item of list) {
      const np = norm(item.path);
      if (np === '/') continue;
      // garante que nenhum ancestral no caminho seja arquivo (ex.: índice legado/conflitante)
      const ancs: string[] = [];
      for (let cur = parentOf(np); cur !== '/'; cur = parentOf(cur)) ancs.push(cur);
      for (let i = ancs.length - 1; i >= 0; i--) {
        const ak = keyOf(ancs[i]!);
        const blk = this.nodes.get(ak);
        if (blk && blk.type === 'file') this._desviarConflito(blk);
      }
      const n: IndexNode = { ...item, path: np };
      const ja = this.nodes.get(keyOf(np));
      if (ja && ja.type === 'dir' && n.type === 'file') {
        n.path = caminhoConflito(np, (c) => this.nodes.has(keyOf(c)));
      } else if (ja && ja.type === 'file' && n.type === 'dir') {
        this._desviarConflito(ja);
      }
      this._insert(n);
    }
  }

  private _desviarConflito(arq: FileNode): void {
    const orig = arq.path;
    const ok = keyOf(orig);
    const pk = keyOf(parentOf(orig));
    const livre = caminhoConflito(orig, (c) => this.nodes.has(keyOf(c)));
    this.nodes.delete(ok);
    this.children.get(pk)?.delete(ok);
    arq.path = livre;
    this.nodes.set(keyOf(livre), arq);
    this.children.get(pk)?.add(keyOf(livre));
    this._insert({ path: orig, type: 'dir', mtime: arq.mtime || Date.now(), ctime: arq.ctime || Date.now() });
  }

  toJSON(): Required<IndexJSON> {
    return { app: 'x-disk', version: 1, rev: this.rev, savedAt: Date.now(), nodes: [...this.nodes.values()], meta: this.meta };
  }

  _insert(node: IndexNode): void {
    node.path = norm(node.path);
    const k = keyOf(node.path);
    const pk = keyOf(parentOf(node.path));
    if (!this.nodes.has(pk)) this.mkdirp(parentOf(node.path), true);
    this.nodes.set(k, node);
    this.children.get(pk)!.add(k);
    if (node.type === 'dir' && !this.children.has(k)) this.children.set(k, new Set());
  }

  changed(): void {
    this.rev++;
    this._agendarSalvar(500);
    if (this.onChange) this.onChange();
  }

  private _agendarSalvar(atraso = 500): void {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      try {
        this.saveNow();
      } catch (e) {
        if (this.onError) this.onError(e);
        if (this._saveRetries < 5) {
          this._saveRetries++;
          this._agendarSalvar(1000 * this._saveRetries);
        }
      }
    }, atraso);
  }

  saveNow(): void {
    clearTimeout(this._saveTimer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    const payload = JSON.stringify(this.toJSON());
    fs.writeFileSync(tmp, payload);
    try {
      fs.renameSync(tmp, this.file);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        try { fs.writeFileSync(this.file, payload); } finally { try { fs.rmSync(tmp, { force: true }); } catch {} }
      } else {
        try { fs.rmSync(tmp, { force: true }); } catch {}
        throw e;
      }
    }
    this._saveRetries = 0;
  }

  get(p: string): IndexNode | null { return this.nodes.get(keyOf(p)) || null; }

  list(p: string): IndexNode[] {
    const set = this.children.get(keyOf(p));
    if (!set) return [];
    return [...set].map((k) => this.nodes.get(k)).filter((n): n is IndexNode => !!n);
  }

  mkdirp(p: string, silent?: boolean): DirNode {
    const n = norm(p);
    if (n === '/') return this.nodes.get('/') as DirNode;
    const existing = this.get(n);
    if (existing) {
      if (existing.type !== 'dir') throw erro('Existe um arquivo com esse nome', 'ENOTDIR');
      return existing;
    }
    this.mkdirp(parentOf(n), true);
    const now = Date.now();
    const node: DirNode = { path: n, type: 'dir', mtime: now, ctime: now };
    this._insert(node);
    if (!silent) this.changed(); else this.rev++;
    return node;
  }

  mkdir(p: string): DirNode {
    const n = norm(p);
    if (this.get(n)) throw erro('Já existe', 'EEXIST');
    const parent = this.get(parentOf(n));
    if (!parent || parent.type !== 'dir') throw erro('Pasta pai não existe', 'ENOENT');
    const node = this.mkdirp(n, true);
    this.changed();
    return node;
  }

  /** Grava/atualiza arquivo. Retorna as partes antigas (para apagar no Telegram se ficarem órfãs). */
  putFile(p: string, { size, parts, mtime }: { size: number; parts: Part[]; mtime?: number }): Part[] {
    const n = norm(p);
    const parent = this.get(parentOf(n));
    if (!parent || parent.type !== 'dir') throw erro('Pasta pai não existe', 'ENOENT');
    const old = this.get(n);
    if (old && old.type === 'dir') throw erro('É uma pasta', 'EISDIR');
    const now = Date.now();
    const node: FileNode = { path: old ? old.path : n, type: 'file', size, parts, mtime: mtime || now, ctime: old ? old.ctime : now };
    if (old) this.nodes.set(keyOf(n), node); else this._insert(node);
    this.changed();
    return old ? old.parts || [] : [];
  }

  /** Remove arquivo ou pasta (recursivo). Retorna todas as partes removidas. */
  remove(p: string): Part[] {
    const k = keyOf(p);
    if (k === '/') throw erro('Não pode apagar a raiz', 'EPERM');
    const node = this.nodes.get(k);
    if (!node) throw erro('Não encontrado', 'ENOENT');
    const removed: Part[] = [];
    const walk = (key: string): void => {
      const nd = this.nodes.get(key);
      if (!nd) return;
      if (nd.type === 'dir') for (const c of [...(this.children.get(key) || [])]) walk(c);
      else removed.push(...(nd.parts || []));
      this.nodes.delete(key);
      this.children.delete(key);
    };
    walk(k);
    this.children.get(keyOf(parentOf(node.path)))?.delete(k);
    this.changed();
    return removed;
  }

  /** Nós da subárvore de key (a própria pasta primeiro). */
  private _subarvore(key: string): IndexNode[] {
    const items: IndexNode[] = [];
    const walk = (k: string): void => {
      const nd = this.nodes.get(k);
      if (!nd) return;
      items.push(nd);
      if (nd.type === 'dir') for (const c of this.children.get(k) || []) walk(c);
    };
    walk(key);
    return items;
  }

  /** Move/renomeia. Só mexe no índice: nada é reenviado ao Telegram. */
  move(from: string, to: string, overwrite?: boolean): Part[] {
    const src = this.get(from);
    if (!src) throw erro('Origem não existe', 'ENOENT');
    const dst = norm(to);
    if (keyOf(dst) === keyOf(from) && src.path === dst) return [];
    if (dentro(dst, from) && keyOf(dst) !== keyOf(from)) {
      throw erro('Não pode mover para dentro de si mesmo', 'EINVAL');
    }
    // destino é pasta acima da origem: sobrescrever apagaria a própria origem
    if (dentro(from, dst) && keyOf(dst) !== keyOf(from)) throw erro('O destino contém a origem', 'EINVAL');
    const parent = this.get(parentOf(dst));
    if (!parent || parent.type !== 'dir') throw erro('Pasta destino não existe', 'ENOENT');
    let removed: Part[] = [];
    const existing = this.get(dst);
    if (existing && keyOf(dst) !== keyOf(from)) {
      if (!overwrite) throw erro('Destino existe', 'EEXIST');
      removed = this.remove(dst);
    }
    const srcKey = keyOf(from);
    const items = this._subarvore(srcKey);
    const srcPath = src.path;
    // remove da árvore
    for (const nd of items) { this.nodes.delete(keyOf(nd.path)); this.children.delete(keyOf(nd.path)); }
    this.children.get(keyOf(parentOf(srcPath)))?.delete(srcKey);
    // reinsere com novo caminho (pais antes dos filhos)
    for (const nd of items) {
      nd.path = dst + nd.path.slice(srcPath.length);
      this._insert(nd);
    }
    this.changed();
    return removed;
  }

  copy(from: string, to: string, overwrite?: boolean): Part[] {
    const src = this.get(from);
    if (!src) throw erro('Origem não existe', 'ENOENT');
    const dst = norm(to);
    // copiar sobre si mesmo ou para dentro de si apagaria a origem antes de ler
    if (dentro(dst, from) || dentro(from, dst)) throw erro('Não pode copiar para si mesmo', 'EINVAL');
    const parent = this.get(parentOf(dst));
    if (!parent || parent.type !== 'dir') throw erro('Pasta destino não existe', 'ENOENT');
    let removed: Part[] = [];
    if (this.get(dst)) {
      if (!overwrite) throw erro('Destino existe', 'EEXIST');
      removed = this.remove(dst);
    }
    const srcPath = src.path;
    for (const nd of this._subarvore(keyOf(from))) {
      const copia = structuredClone(nd);
      copia.path = dst + nd.path.slice(srcPath.length);
      this._insert(copia); // cópia compartilha as mesmas mensagens (sem reenviar)
    }
    this.changed();
    return removed;
  }

  /**
   * Apagar na unidade = mover para \Lixeira mantendo o caminho original (\Lixeira\Fotos\a.jpg), sem
   * tocar no Telegram. O Explorer apaga pasta arquivo por arquivo, então a estrutura se mantém.
   */
  paraLixeira(p: string, agora = Date.now()): void {
    if (keyOf(p) === '/') throw erro('Não pode apagar a raiz', 'EPERM');
    if (!this.get(p)) throw erro('Não encontrado', 'ENOENT');
    for (const f of this._subarvore(keyOf(p))) {
      if (f.type !== 'file') continue;
      let dst = LIXEIRA + f.path;
      this.mkdirp(parentOf(dst), true); // ENOTDIR se um arquivo da lixeira tem o nome da pasta: o DELETE falha, nada se perde
      if (this.get(dst)) dst = caminhoConflito(dst, (c) => this.nodes.has(keyOf(c)));
      this.move(f.path, dst);
      (this.get(dst) as FileNode).apagadoEm = agora;
    }
    if (this.get(p)) this.remove(p); // sobraram só pastas vazias: não há partes para apagar
    this.changed();
  }

  /** Tira da lixeira o que foi apagado antes de 'antesDe' (Infinity = tudo). Retorna as partes para apagar no Telegram. */
  esvaziarLixeira(antesDe = Infinity): { partes: Part[]; itens: number } {
    if (!this.get(LIXEIRA)) return { partes: [], itens: 0 };
    const partes: Part[] = [];
    let itens = 0;
    for (const n of this._subarvore(keyOf(LIXEIRA))) {
      if (n.type !== 'file' || (n.apagadoEm ?? n.mtime) >= antesDe) continue;
      partes.push(...this.remove(n.path));
      itens++;
    }
    // pastas que ficaram vazias (das mais fundas para cima)
    const dirs = this._subarvore(keyOf(LIXEIRA)).filter((n) => n.type === 'dir' && n.path !== LIXEIRA).sort((a, b) => b.path.length - a.path.length);
    for (const d of dirs) if (!this.children.get(keyOf(d.path))?.size) this.remove(d.path);
    return { partes, itens };
  }

  /** Mensagens ainda usadas por algum arquivo (cópias compartilham mensagens). Conjunto de tagParte. */
  usedTags(): Set<string> {
    const s = new Set<string>();
    for (const n of this.nodes.values()) if (n.type === 'file') for (const pt of n.parts || []) s.add(tagParte(pt));
    return s;
  }

  stats(): { files: number; dirs: number; bytes: number } {
    let files = 0, dirs = 0, bytes = 0;
    for (const n of this.nodes.values()) {
      if (n.type === 'file') { files++; bytes += n.size || 0; } else dirs++;
    }
    return { files, dirs: dirs - 1, bytes };
  }
}

export { IndexStore, norm, keyOf, parentOf, baseOf, tagParte, caminhoConflito, dentro, LIXEIRA };
