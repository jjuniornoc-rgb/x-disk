// Servidor WebDAV local (127.0.0.1) que expõe o índice + Telegram como sistema de arquivos.
// O rclone (com WinFsp) monta este servidor como letra de unidade no Windows.
import http from 'http';
import type { AddressInfo } from 'net';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { norm, parentOf, baseOf, dentro, LIXEIRA, tagParte as tagMsg, type IndexStore } from './index-store';
import { erro, type ChatRef, type ErroFs, type FileNode, type IndexNode, type Part } from './types';

const PART_SIZE = 1900 * 1024 * 1024; // abaixo do limite de 2 GB por arquivo do Telegram
const FAKE_TOTAL = 1024 ** 5; // 1 PB: o Windows mostra a unidade como "infinita"

const ESC: Record<string, string> = { '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' };
const esc = (s: unknown): string => String(s).replace(/[<>&'"]/g, (c) => ESC[c]!);
const hrefOf = (p: string, isDir: boolean, pre: string = ''): string => {
  const enc = pre + p.split('/').map((s) => encodeURIComponent(s)).join('/');
  return isDir && !enc.endsWith('/') ? enc + '/' : enc;
};
const igual = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const MIME: Record<string, string> = { '.txt': 'text/plain', '.html': 'text/html', '.json': 'application/json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.mp3': 'audio/mpeg', '.pdf': 'application/pdf', '.zip': 'application/zip' };

const tagParte = (x: Part): string | number => (x.chat ? `${x.chat.type[0]}${x.chat.id || ''}.${x.msgId}` : x.msgId);

/** O que o servidor precisa do Telegram (os testes passam um armazenamento falso em disco). */
export interface Armazenamento {
  uploadFile(local: string, nome: string, legenda: string, onProgress?: (frac: number) => void, ref?: ChatRef | null): Promise<{ msgId: number; size?: number }>;
  readRange(part: Part, start: number, end: number): AsyncIterable<Buffer>;
  deleteMessages(ids: number[], ref?: ChatRef | null): Promise<void>;
}

/** Pastas = canais (pastas.ts). Todos opcionais. */
export interface Ganchos {
  canalPara?: (p: string) => Promise<ChatRef | null>;
  aoCriarPasta?: (p: string) => void;
  aoMover?: (de: string, para: string, copia: boolean) => void;
  antesDeApagar?: (p: string) => boolean;
  aoListar?: (arquivos: FileNode[]) => void;
}

export interface Atividade { id: string; type: 'baixando' | 'recebendo' | 'enviando'; name: string; done: number; total: number; started: number; aviso?: number }

type Req = http.IncomingMessage & { pre?: string | null };
type Res = http.ServerResponse;
type Log = (...a: unknown[]) => void;

class DriveServer {
  index: IndexStore;
  ganchos: Ganchos;
  storage: Armazenamento;
  tmpDir: string;
  token: string | null;
  log: Log;
  onActivity: () => void;
  server: http.Server | null = null;
  port = 0;
  active = new Map<string, Atividade>();

  /**
   * @param o.tmpDir pasta para receber arquivos antes de enviar
   * @param o.token  token Bearer exigido (rclone envia)
   */
  constructor({ index, storage, tmpDir, token, log, onActivity, ganchos }: {
    index: IndexStore; storage: Armazenamento; tmpDir: string; token?: string | null; log?: Log; onActivity?: () => void; ganchos?: Ganchos;
  }) {
    this.index = index;
    this.ganchos = ganchos || {};
    this.storage = storage;
    this.tmpDir = tmpDir;
    this.token = token || null;
    this.log = log || (() => {});
    this.onActivity = onActivity || (() => {});
    fs.mkdirSync(tmpDir, { recursive: true });
  }

  listen(port = 0): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => { this._handle(req, res).catch((e: ErroFs) => this._fail(res, e)); });
      this.server = server;
      server.requestTimeout = 0;
      server.headersTimeout = 60000;
      server.keepAliveTimeout = 30000;
      server.on('error', reject);
      server.listen(port, '127.0.0.1', () => { this.port = (server.address() as AddressInfo).port; resolve(this.port); });
    });
  }

  close(): Promise<void> { return new Promise((r) => (this.server ? this.server.close(() => r()) : r())); }

  _fail(res: Res, e: ErroFs): void {
    const map: Record<string, number> = { ENOENT: 404, EEXIST: 412, EISDIR: 405, ENOTDIR: 409, EPERM: 403, EINVAL: 400, E2BIG: 413 };
    const code = (e.code && map[e.code]) || 500;
    if (code === 500) this.log('Erro:', e.stack || e.message);
    if (!res.headersSent) { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); }
    res.end(String(e.message || e));
  }

  _track(type: Atividade['type'], name: string, total: number): Atividade {
    const id = crypto.randomBytes(4).toString('hex');
    const t: Atividade = { id, type, name, done: 0, total, started: Date.now() };
    this.active.set(id, t);
    this.onActivity();
    return t;
  }
  _untrack(t: Atividade): void { this.active.delete(t.id); this.onActivity(); }

  /** Caminho da URL sem o prefixo do token (modo net use). */
  _semPrefixo(pathname: string, pre?: string | null): string {
    if (pre && (pathname === pre || pathname.startsWith(pre + '/'))) pathname = pathname.slice(pre.length) || '/';
    let p: string;
    try { p = decodeURIComponent(pathname); } catch { p = pathname; }
    return norm(p);
  }

  _pathOf(req: Req): string { return this._semPrefixo(new URL(req.url || '/', 'http://x').pathname, req.pre); }

  /**
   * '' = autorizado pelo cabeçalho Bearer (rclone); '/<token>' = autorizado pelo prefixo na URL
   * (o WebDAV nativo do Windows não envia Bearer); null = recusado.
   */
  _autorizar(req: Req): string | null {
    if (!this.token) return '';
    if (igual(req.headers.authorization || '', `Bearer ${this.token}`)) return '';
    const pathname = new URL(req.url || '/', 'http://x').pathname;
    const seg = pathname.slice(1).split('/')[0] || '';
    if (igual(seg, this.token)) return '/' + this.token;
    return null;
  }

  async _handle(req: Req, res: Res): Promise<void> {
    req.pre = this._autorizar(req);
    if (req.pre === null) {
      // OPTIONS não expõe nada e o Windows a envia para a raiz antes de montar
      if (req.method === 'OPTIONS') { res.writeHead(200, { DAV: '1,2', 'MS-Author-Via': 'DAV' }); res.end(); return; }
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }); res.end(); return;
    }
    const p = this._pathOf(req);
    res.setHeader('DAV', '1,2');
    res.setHeader('MS-Author-Via', 'DAV');
    switch (req.method) {
      case 'OPTIONS':
        res.writeHead(200, { Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK' });
        res.end(); return;
      case 'PROPFIND': return this._propfind(req, res, p);
      case 'PROPPATCH': return this._proppatch(req, res, p);
      case 'GET': case 'HEAD': return this._get(req, res, p);
      case 'PUT': return this._put(req, res, p);
      case 'DELETE': return this._delete(req, res, p);
      case 'MKCOL': return this._mkcol(req, res, p);
      case 'MOVE': case 'COPY': return this._moveCopy(req, res, p);
      case 'LOCK': return this._lock(req, res, p);
      case 'UNLOCK': res.writeHead(204); res.end(); return;
      default: res.writeHead(405); res.end();
    }
  }

  _readBody(req: Req, maxBytes = 1024 * 1024): Promise<string> {
    return new Promise((resolve, reject) => {
      const ch: Buffer[] = [];
      let total = 0;
      let tooBig = false;
      req.on('data', (c: Buffer) => {
        if (tooBig) return;
        total += c.length;
        if (total > maxBytes) {
          tooBig = true;
          ch.length = 0;
          req.resume();
          reject(erro('Corpo muito grande', 'E2BIG'));
          return;
        }
        ch.push(c);
      });
      req.on('error', reject);
      req.on('aborted', () => reject(new Error('Requisição cancelada')));
      req.on('end', () => { if (!tooBig) resolve(Buffer.concat(ch).toString('utf8')); });
    });
  }

  _propXml(node: IndexNode, pre?: string | null): string {
    const isDir = node.type === 'dir';
    const mtime = new Date(node.mtime || Date.now()).toUTCString();
    const ctime = new Date(node.ctime || node.mtime || Date.now()).toISOString();
    const name = node.path === '/' ? 'x-Disk' : baseOf(node.path);
    let props = `<D:displayname>${esc(name)}</D:displayname><D:getlastmodified>${mtime}</D:getlastmodified><D:creationdate>${ctime}</D:creationdate>`;
    if (node.type === 'dir') {
      props += '<D:resourcetype><D:collection/></D:resourcetype>';
      if (node.path === '/') {
        const used = this.index.stats().bytes;
        props += `<D:quota-used-bytes>${used}</D:quota-used-bytes><D:quota-available-bytes>${FAKE_TOTAL - used}</D:quota-available-bytes>`;
      }
    } else {
      const ext = path.extname(node.path).toLowerCase();
      props += `<D:resourcetype/><D:getcontentlength>${node.size || 0}</D:getcontentlength><D:getcontenttype>${MIME[ext] || 'application/octet-stream'}</D:getcontenttype><D:getetag>"${(node.parts || []).map(tagParte).join('-')}-${node.size}"</D:getetag>`;
    }
    props += '<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>';
    return `<D:response><D:href>${esc(hrefOf(node.path, isDir, pre || ''))}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
  }

  async _propfind(req: Req, res: Res, p: string): Promise<void> {
    await this._readBody(req);
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); res.end(); return; }
    const depth = req.headers.depth === '0' ? 0 : 1;
    let xml = '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">';
    xml += this._propXml(node, req.pre);
    if (depth > 0 && node.type === 'dir') {
      const filhos = this.index.list(p);
      for (const c of filhos) xml += this._propXml(c, req.pre);
      if (this.ganchos.aoListar) { try { this.ganchos.aoListar(filhos.filter((c): c is FileNode => c.type === 'file')); } catch {} }
    }
    xml += '</D:multistatus>';
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(xml);
  }

  async _proppatch(req: Req, res: Res, p: string): Promise<void> {
    const body = await this._readBody(req);
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); res.end(); return; }
    // Aceita (e ignora) propriedades do Windows, respondendo OK para cada uma
    const names = [...body.matchAll(/<(?:[\w-]+:)?(Win32\w+|getlastmodified|[\w-]+)\s*(?:xmlns[^>]*)?>/g)].map((m) => m[1]!).filter((n) => !['propertyupdate', 'set', 'prop', 'remove'].includes(n));
    const props = [...new Set(names)].map((n) => `<Z:${n} xmlns:Z="urn:schemas-microsoft-com:"/>`).join('');
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${esc(hrefOf(node.path, node.type === 'dir', req.pre || ''))}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`);
  }

  async _get(req: Req, res: Res, p: string): Promise<void> {
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); res.end(); return; }
    if (node.type === 'dir') {
      const items = this.index.list(p).map((c) => `<li><a href="${esc(hrefOf(c.path, c.type === 'dir', req.pre || ''))}">${esc(baseOf(c.path))}${c.type === 'dir' ? '/' : ''}</a></li>`).join('');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.method === 'HEAD' ? '' : `<!doctype html><meta charset="utf-8"><h3>${esc(node.path)}</h3><ul>${items}</ul>`);
      return;
    }
    const size = node.size || 0;
    let start = 0, end = size - 1, status = 200;
    const range = req.headers.range;
    if (range && size > 0) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        if (m[1] === '') { start = Math.max(size - Number(m[2]), 0); }
        else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
        if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
        status = 206;
      }
    }
    const ext = path.extname(node.path).toLowerCase();
    const headers: http.OutgoingHttpHeaders = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': size === 0 ? 0 : end - start + 1,
      'Accept-Ranges': 'bytes',
      'Last-Modified': new Date(node.mtime).toUTCString(),
      ETag: `"${(node.parts || []).map(tagParte).join('-')}-${size}"`,
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || size === 0) { res.end(); return; }

    const t = this._track('baixando', baseOf(node.path), end - start + 1);
    let aborted = false;
    res.on('close', () => { aborted = true; });
    try {
      let partStart = 0;
      for (const part of node.parts) {
        const partEnd = partStart + part.size - 1;
        if (partEnd >= start && partStart <= end) {
          const s = Math.max(start, partStart) - partStart;
          const e = Math.min(end, partEnd) - partStart;
          for await (const buf of this.storage.readRange(part, s, e)) {
            if (aborted) break;
            t.done += buf.length;
            if (Date.now() - (t.aviso || 0) > 1000) { t.aviso = Date.now(); this.onActivity(); }
            if (!res.write(buf)) await new Promise((r) => { res.once('drain', r); res.once('close', r); });
          }
        }
        if (aborted) break;
        partStart += part.size;
      }
      res.end();
    } catch (e) {
      this.log('Falha ao ler', node.path, (e as Error).message);
      res.destroy(e as Error);
    } finally { this._untrack(t); }
  }

  async _put(req: Req, res: Res, p: string): Promise<void> {
    if (p === '/') { res.writeHead(405); res.end(); return; }
    const parent = this.index.get(parentOf(p));
    if (!parent || parent.type !== 'dir') { req.resume(); res.writeHead(409); res.end('Pasta pai não existe'); return; }
    const existing = this.index.get(p);
    if (existing && existing.type === 'dir') { req.resume(); res.writeHead(405); res.end(); return; }

    // 1) recebe o conteúdo em arquivos temporários, já dividido em partes < 2 GB
    const id = crypto.randomBytes(6).toString('hex');
    const files: string[] = [];
    let total = 0, curSize = 0;
    let cur: fs.WriteStream | null = null;
    const ends: Promise<void>[] = [];
    const fecharStream = (w: fs.WriteStream, abortar = false): Promise<void> => {
      if (w.closed || w.destroyed) return Promise.resolve();
      return new Promise<void>((r) => {
        const done = () => { w.off('close', done); w.off('finish', done); w.off('error', done); r(); };
        w.once('close', done);
        w.once('finish', done);
        w.once('error', done);
        if (abortar) w.destroy(); else w.end();
      });
    };
    // erro de disco (cheio, sem permissão) derruba o envio em vez do processo inteiro
    const openPart = (): fs.WriteStream => {
      const f = path.join(this.tmpDir, `${id}.${files.length}.part`);
      files.push(f);
      const w = fs.createWriteStream(f);
      w.on('error', (e) => { if (!req.destroyed) req.destroy(e); });
      cur = w; curSize = 0;
      return w;
    };
    const closePart = (abortar = false) => {
      const c = cur; cur = null;
      return Promise.all([...ends, ...(c ? [fecharStream(c, abortar)] : [])]);
    };
    const tRecv = this._track('recebendo', baseOf(p), Number(req.headers['content-length']) || 0);
    try {
      await new Promise<void>((resolve, reject) => {
        req.on('error', reject);
        req.on('aborted', () => reject(new Error('Envio cancelado')));
        req.on('data', (chunk: Buffer) => {
          let off = 0;
          while (off < chunk.length) {
            const w: fs.WriteStream = cur ?? openPart();
            const take = Math.min(chunk.length - off, PART_SIZE - curSize);
            const slice = chunk.subarray(off, off + take);
            if (!w.write(slice)) {
              // se a parte for fechada (limite de 1,9 GB) antes do 'drain', ele nunca vem: retoma no 'finish'
              const go = () => { w.off('drain', go); w.off('finish', go); req.resume(); };
              req.pause(); w.once('drain', go); w.once('finish', go);
            }
            curSize += take; total += take; off += take; tRecv.done = total;
            if (Date.now() - (tRecv.aviso || 0) > 500) { tRecv.aviso = Date.now(); this.onActivity(); }
            if (curSize >= PART_SIZE) { cur = null; ends.push(fecharStream(w)); }
          }
        });
        req.on('end', resolve);
      });
      await closePart(false);
    } catch (e) {
      await closePart(true);
      files.forEach((f) => fs.rm(f, { force: true }, () => {}));
      this._untrack(tRecv);
      throw e;
    }
    this._untrack(tRecv);

    // 2) envia as partes para o canal
    const name = baseOf(p);
    const parts: Part[] = [];
    const tUp = this._track('enviando', name, total);
    let ref: ChatRef | null = null;
    try {
      ref = this.ganchos.canalPara ? await this.ganchos.canalPara(p) : null;
      let sent = 0;
      for (let i = 0; i < files.length; i++) {
        const st = fs.statSync(files[i]!);
        if (st.size === 0) continue;
        const partName = files.length > 1 ? `${name}.parte${String(i + 1).padStart(3, '0')}` : name;
        const caption = `📁 ${p}${files.length > 1 ? ` (parte ${i + 1}/${files.length})` : ''}`;
        const r = await this.storage.uploadFile(files[i]!, partName, caption, (frac) => {
          tUp.done = sent + Math.round(frac * st.size);
          if (Date.now() - (tUp.aviso || 0) > 500) { tUp.aviso = Date.now(); this.onActivity(); }
        }, ref);
        sent += st.size;
        parts.push(ref ? { msgId: r.msgId, size: st.size, chat: ref, dono: true } : { msgId: r.msgId, size: st.size });
      }
    } catch (e) {
      // desfaz o que já subiu
      if (parts.length) this.storage.deleteMessages(parts.map((x) => x.msgId), ref).catch(() => {});
      throw e;
    } finally {
      this._untrack(tUp);
      files.forEach((f) => fs.rm(f, { force: true }, () => {}));
    }

    // 3) grava no índice e apaga a versão antiga (se ninguém mais usa)
    let old: Part[];
    try {
      old = this.index.putFile(p, { size: total, parts });
    } catch (e) {
      if (parts.length) this.storage.deleteMessages(parts.map((x) => x.msgId), ref).catch(() => {});
      throw e;
    }
    await this._deleteOrphans(old);
    res.writeHead(existing ? 204 : 201);
    res.end();
  }

  async _deleteOrphans(parts: Part[]): Promise<void> {
    if (!parts || !parts.length) return;
    const used = this.index.usedTags();
    // apaga só mensagens dos canais do x-Disk (principal e pastas); conversas importadas nunca são apagadas
    const grupos = new Map<string, Set<number>>();
    for (const x of parts) {
      if (x.chat && !x.dono) continue;
      if (used.has(tagMsg(x))) continue;
      const k = x.chat ? JSON.stringify(x.chat) : '';
      if (!grupos.has(k)) grupos.set(k, new Set());
      grupos.get(k)!.add(x.msgId);
    }
    for (const [k, ids] of grupos) {
      try { await this.storage.deleteMessages([...ids], k ? JSON.parse(k) as ChatRef : null); } catch (e) { this.log('Não consegui apagar mensagens antigas', (e as Error).message); }
    }
  }

  async _delete(_req: Req, res: Res, p: string): Promise<void> {
    const manter = this.ganchos.antesDeApagar ? this.ganchos.antesDeApagar(p) : false;
    if (!manter && !dentro(p, LIXEIRA)) {
      // apagar vai para a lixeira; só apagar de dentro dela (ou ela expirar) tira do Telegram
      this.index.paraLixeira(p);
      res.writeHead(204);
      res.end();
      return;
    }
    const removed = this.index.remove(p);
    if (!manter) await this._deleteOrphans(removed);
    res.writeHead(204);
    res.end();
  }

  async _mkcol(req: Req, res: Res, p: string): Promise<void> {
    await this._readBody(req);
    if (this.index.get(p)) { res.writeHead(405); res.end(); return; }
    const parent = this.index.get(parentOf(p));
    if (!parent) { res.writeHead(409); res.end(); return; }
    this.index.mkdir(p);
    if (this.ganchos.aoCriarPasta) this.ganchos.aoCriarPasta(p);
    res.writeHead(201);
    res.end();
  }

  async _moveCopy(req: Req, res: Res, p: string): Promise<void> {
    const destHeader = req.headers.destination;
    if (!destHeader || Array.isArray(destHeader)) { res.writeHead(400); res.end('Sem Destination'); return; }
    let dest: string;
    try { dest = this._semPrefixo(new URL(destHeader, 'http://x').pathname, req.pre); } catch { res.writeHead(400); res.end(); return; }
    const ow = req.headers.overwrite;
    const overwrite = (typeof ow === 'string' ? ow : 'T').toUpperCase() !== 'F';
    const existed = !!this.index.get(dest);
    const removed = req.method === 'MOVE' ? this.index.move(p, dest, overwrite) : this.index.copy(p, dest, overwrite);
    await this._deleteOrphans(removed);
    if (this.ganchos.aoMover) this.ganchos.aoMover(p, dest, req.method === 'COPY');
    res.writeHead(existed ? 204 : 201);
    res.end();
  }

  async _lock(req: Req, res: Res, p: string): Promise<void> {
    await this._readBody(req);
    const token = 'opaquelocktoken:' + crypto.randomUUID();
    if (!this.index.get(p)) {
      // Windows cria arquivo vazio com LOCK antes do PUT
      const parent = this.index.get(parentOf(p));
      if (parent && parent.type === 'dir') this.index.putFile(p, { size: 0, parts: [] });
    }
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Lock-Token': `<${token}>` });
    res.end(`<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth><D:timeout>Second-3600</D:timeout><D:locktoken><D:href>${token}</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>`);
  }
}

export { DriveServer, PART_SIZE };
