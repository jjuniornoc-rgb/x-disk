// Sincronização:
//  1) importa arquivos que já estão no Telegram (Mensagens Salvas, grupos, canais) para a unidade,
//     organizados em \Telegram\<conversa>\<Fotos|Vídeos|...>. Nada é reenviado: a unidade só aponta
//     para a mensagem original. Apagar na unidade NÃO apaga a mensagem original.
//  2) mescla o índice entre computadores (merge de 3 vias: base, local, remoto).
import path from 'path';
import { keyOf, parentOf, caminhoConflito, type IndexStore } from './index-store';
import type { ChatRef, IndexJSON, IndexMeta, IndexNode, ItemMidia, Part, PastaCanal, SyncChat } from './types';

const PASTA_RAIZ = '/Telegram';

const CATEGORIAS: [string, RegExp][] = [
  ['Fotos', /^(jpe?g|png|gif|webp|bmp|heic|heif|tiff?|svg|ico|raw|cr2|nef|dng|psd)$/],
  ['Vídeos', /^(mp4|mkv|avi|mov|wmv|flv|webm|m4v|3gp|ts|mts|m2ts|mpe?g|vob)$/],
  ['Músicas', /^(mp3|wav|flac|aac|ogg|oga|opus|m4a|wma|aiff?|mid|midi)$/],
  ['Documentos', /^(pdf|docx?|xlsx?|xlsm|pptx?|txt|rtf|odt|ods|odp|csv|epub|mobi|azw3?|md|json|xml|html?|srt|ass)$/],
  ['Programas', /^(exe|msi|msix|appx|apk|apks|xapk|apkm|aab|dmg|pkg|deb|rpm|appimage|bat|cmd|ps1|jar|sh|reg)$/],
  ['Compactados', /^(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|iso|img|cab)$/],
];

function categoria(nome: string, mime?: string): string {
  const ext = path.extname(nome || '').slice(1).toLowerCase();
  for (const [cat, re] of CATEGORIAS) if (re.test(ext)) return cat;
  const m = String(mime || '');
  if (m.startsWith('image/')) return 'Fotos';
  if (m.startsWith('video/')) return 'Vídeos';
  if (m.startsWith('audio/')) return 'Músicas';
  if (/pdf|msword|officedocument|text\//.test(m)) return 'Documentos';
  if (/android\.package|msdownload|x-msi/.test(m)) return 'Programas';
  if (/zip|rar|7z|compressed|tar/.test(m)) return 'Compactados';
  return 'Outros';
}

/** Nome válido no Windows. */
function nomeSeguro(s: unknown, padrao?: string): string {
  let n = String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = '_' + n;
  if (!n) n = padrao || 'sem nome';
  if (n.length > 150) { const ext = path.extname(n).slice(0, 12); n = n.slice(0, 150 - ext.length) + ext; }
  return n;
}

const chaveDoRef = (ref: ChatRef): string => (ref.type === 'self' ? 'self' : (ref.type === 'channel' ? 'c' : ref.type === 'chat' ? 'g' : 'u') + ref.id);
const chaveDaParte = (pt: Part): string | null => (pt.chat ? chaveDoRef(pt.chat) + ':' + pt.msgId : null);

/** Caminho livre: "foto.jpg", "foto (2).jpg", ... */
function caminhoLivre(index: IndexStore, p: string): string {
  if (!index.get(p)) return p;
  const ext = path.posix.extname(p);
  const base = p.slice(0, p.length - ext.length);
  for (let i = 2; ; i++) { const c = `${base} (${i})${ext}`; if (!index.get(c)) return c; }
}

/** O que a sincronização precisa do Telegram (os testes passam um falso). */
export interface FonteMidia {
  varrerMidia(ref: ChatRef, minId: number): AsyncIterable<ItemMidia>;
}

export interface Progresso { conversa: string; novos: number; vistos: number }

/**
 * Importa os arquivos novos das conversas marcadas.
 * @param conversas lista de meta.sync.chats marcadas (lastId/sinc são atualizados nelas)
 */
async function importarConversas(tg: FonteMidia, index: IndexStore, conversas: SyncChat[],
  { log, progresso, cancelado }: { log?: (...a: unknown[]) => void; progresso?: (p: Progresso) => void; cancelado?: () => boolean } = {}): Promise<number> {
  const conhecidas = new Set<string>();
  for (const n of index.nodes.values()) if (n.type === 'file') for (const pt of n.parts || []) { const k = chaveDaParte(pt); if (k) conhecidas.add(k); }
  let total = 0;
  for (const c of conversas) {
    if (cancelado && cancelado()) break;
    const pasta = `${PASTA_RAIZ}/${nomeSeguro(c.title, 'Conversa')}`;
    const ck = chaveDoRef(c.ref);
    let maior = c.lastId || 0, novos = 0, vistos = 0, interrompido = false;
    if (progresso) progresso({ conversa: c.title, novos: 0, vistos: 0 });
    for await (const { msg, info } of tg.varrerMidia(c.ref, c.lastId || 0)) {
      if (cancelado && cancelado()) { interrompido = true; break; }
      vistos++;
      maior = Math.max(maior, msg.id);
      if (!info || conhecidas.has(ck + ':' + msg.id)) continue;
      const dir = `${pasta}/${categoria(info.name, info.mime)}`;
      index.mkdirp(dir, true);
      const p = caminhoLivre(index, `${dir}/${nomeSeguro(info.name, 'arquivo_' + msg.id)}`);
      const parte: Part = { msgId: msg.id, size: info.size, chat: c.ref };
      if (info.thumb) parte.thumb = info.thumb;
      index.putFile(p, { size: info.size, parts: [parte], mtime: (msg.date || 0) * 1000 || Date.now() });
      conhecidas.add(ck + ':' + msg.id);
      novos++; total++;
      if (progresso && novos % 10 === 0) progresso({ conversa: c.title, novos, vistos });
    }
    if (!interrompido) {
      c.lastId = maior;
      c.sinc = Date.now();
    }
    if (!interrompido || novos > 0) index.changed();
    if (log) log(`Sincronização: ${c.title} -> ${novos} arquivo(s) novo(s)${interrompido ? ' (interrompida)' : ''}.`);
  }
  return total;
}

// ---------- mesclagem entre computadores ----------
const assinatura = (n: IndexNode | undefined): string | null => (!n ? null : n.type === 'dir' ? 'd' : JSON.stringify([n.size, n.parts, n.mtime]));

function jsonCanonico(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(jsonCanonico).join(',') + ']';
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + jsonCanonico(obj[k])).join(',') + '}';
}

function mesclarMeta(base: IndexMeta | undefined, local: IndexMeta | undefined, remoto: IndexMeta | undefined): IndexMeta {
  const out: IndexMeta = { ...(remoto || {}), ...(local || {}) };
  const cb = base?.sync?.chats || {}, cl = local?.sync?.chats || {}, cr = remoto?.sync?.chats || {};
  const chats: Record<string, SyncChat> = {};
  for (const k of new Set([...Object.keys(cl), ...Object.keys(cr)])) {
    const l = cl[k], r = cr[k];
    const esc = (!l ? r : !r ? l : (l.at || 0) >= (r.at || 0) ? l : r)!;
    chats[k] = { ...esc, lastId: Math.max(l?.lastId || 0, r?.lastId || 0, cb[k]?.lastId || 0) };
  }
  out.sync = { ...(remoto?.sync || {}), ...(local?.sync || {}), chats };
  // pastas = canais: junta por canal (a mais recente vence; lastId = maior)
  const porCanal = new Map<string, PastaCanal>();
  for (const lado of [base?.pastas, remoto?.pastas, local?.pastas]) {
    for (const e of Object.values(lado || {})) {
      if (!e || !e.ref) continue;
      const id = String(e.ref.id);
      const atual = porCanal.get(id);
      const lastId = Math.max(atual?.lastId || 0, e.lastId || 0);
      porCanal.set(id, !atual || (e.at || 0) >= (atual.at || 0) ? { ...e, lastId } : { ...atual, lastId });
    }
  }
  const ids = new Set([...Object.values(local?.pastas || {}), ...Object.values(remoto?.pastas || {})].filter((e) => e && e.ref).map((e) => String(e.ref.id)));
  out.pastas = {};
  for (const id of ids) { const e = porCanal.get(id)!; out.pastas[keyOf(e.path)] = e; }
  return out;
}

/** Merge de 3 vias dos índices (JSON de IndexStore.toJSON). Retorna {json, igualAoRemoto}. */
function mesclarIndices(base: IndexJSON | null, local: IndexJSON | null, remoto: IndexJSON | null): { json: Required<Pick<IndexJSON, 'app' | 'version' | 'rev' | 'nodes' | 'meta'>>; igualAoRemoto: boolean } {
  const mapa = (j: IndexJSON | null) => new Map((j?.nodes || []).filter((n) => n.path !== '/').map((n) => [keyOf(n.path), n]));
  const B = mapa(base), L = mapa(local), R = mapa(remoto);
  const out = new Map<string, IndexNode>();
  for (const k of new Set([...L.keys(), ...R.keys()])) {
    const b = B.get(k), l = L.get(k), r = R.get(k);
    const sb = assinatura(b), sl = assinatura(l), sr = assinatura(r);
    let pega: IndexNode | null | undefined = null;
    if (l && r) pega = sl === sr ? l : sl === sb ? r : sr === sb ? l : ((r.mtime || 0) > (l.mtime || 0) ? r : l);
    else if (l) pega = b && sl === sb ? null : l;       // apagado no outro computador
    else pega = b && sr === sb ? null : r;              // apagado neste computador
    if (pega) out.set(k, pega);
  }
  // resolve conflitos arquivo vs pasta (ex.: /Docs arquivo num PC e /Docs/manual.pdf no outro)
  for (const nd of [...out.values()]) {
    for (let cur = parentOf(nd.path); cur !== '/'; cur = parentOf(cur)) {
      const ck = keyOf(cur);
      const blk = out.get(ck);
      if (blk && blk.type === 'file') {
        const livre = caminhoConflito(blk.path, (c) => out.has(keyOf(c)));
        out.delete(ck);
        out.set(keyOf(livre), { ...blk, path: livre });
        out.set(ck, { path: blk.path, type: 'dir', mtime: blk.mtime || Date.now(), ctime: blk.ctime || Date.now() });
      }
    }
  }
  const meta = mesclarMeta(base?.meta, local?.meta, remoto?.meta);
  const nodes = [...out.values()];
  let igual = nodes.length === R.size && nodes.every((n) => assinatura(R.get(keyOf(n.path))) === assinatura(n));
  if (igual) igual = jsonCanonico(meta.sync?.chats || {}) === jsonCanonico(remoto?.meta?.sync?.chats || {}) && jsonCanonico(meta.pastas || {}) === jsonCanonico(remoto?.meta?.pastas || {});
  return {
    json: { app: 'x-disk', version: 1, rev: Math.max(local?.rev || 0, remoto?.rev || 0) + (igual ? 0 : 1), nodes, meta },
    igualAoRemoto: igual,
  };
}

export { importarConversas, mesclarIndices, categoria, nomeSeguro, chaveDoRef, chaveDaParte, PASTA_RAIZ };
