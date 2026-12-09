// Conexão com o Telegram (MTProto via GramJS, a mesma base do TeleDrive).
// Login com a conta do usuário, canal privado como "disco", envio/leitura por partes.
import fs from 'fs';
import path from 'path';
import bigInt from 'big-integer';
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { CustomFile } from 'telegram/client/uploads';
import { computeCheck } from 'telegram/Password';
import { LogLevel } from 'telegram/extensions/Logger';
import { Raw } from 'telegram/events';
import { Previas } from './previas';
import type { ChatRef, FileNode, IndexJSON, ItemMidia, MidiaInfo, Part } from './types';

const CHANNEL_TITLE = 'x-Disk';
const CHANNEL_MARK = '#x-disk-v1';
const INDEX_FILE_NAME = 'x-disk-indice.json';
const CHUNK = 1024 * 1024; // 1 MiB por requisição (máximo do upload.GetFile)
const PARALLEL = 4;

function lerVersaoApp(): string {
  for (const rel of ['..', path.join('..', '..')]) {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(__dirname, rel, 'package.json'), 'utf8')).version;
      if (v) return String(v);
    } catch {}
  }
  return '2.0.1';
}
const APP_VERSION = lerVersaoApp();

type Log = (...a: unknown[]) => void;
/** Número da mensagem (canal do x-Disk) ou a parte do índice. */
type ParteRef = Part | number;

/** Campos que os erros do GramJS (RPCError, FloodWait, FileMigrate) podem ter. */
type ErroTg = Error & { errorMessage?: string; code?: string | number; newDc?: number; seconds?: number; cancelled?: boolean };
const msgErro = (e: unknown): string => (e as ErroTg)?.errorMessage || '';

export interface CanalSalvo { id: string; hash: string; title?: string }
export interface Conversa {
  key: string; title: string; kind: string; ref: ChatRef;
  criador: boolean; admin?: boolean; privado?: boolean;
  on?: boolean; jaSincronizada?: boolean;
}
export interface Cancelamento { cancelled: boolean; wake?: () => void }
type EstadoLeitura = { dcId?: number; refRefresh?: boolean };
type ItemFila = { part: Part; o: number; k: string };

/** Onde ficam os recursos (ícones) de um .exe/.dll: lê o cabeçalho PE do 1º trecho. */
function regiaoIconesPE(buf: Buffer | null | undefined): { inicio: number; tam: number } | null {
  try {
    if (!buf || buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) return null;
    const pe = buf.readUInt32LE(0x3c);
    if (pe + 24 > buf.length || buf.readUInt32LE(pe) !== 0x4550) return null;
    const nSec = buf.readUInt16LE(pe + 6), optTam = buf.readUInt16LE(pe + 20), opt = pe + 24;
    const magic = buf.readUInt16LE(opt);
    const dirs = opt + (magic === 0x20b ? 112 : 96);
    if (dirs + 24 > buf.length) return null;
    const rva = buf.readUInt32LE(dirs + 16), tam = buf.readUInt32LE(dirs + 20);
    if (!rva || !tam) return null;
    for (let i = 0, s = opt + optTam; i < nSec && s + 40 <= buf.length; i++, s += 40) {
      const va = buf.readUInt32LE(s + 12), vtam = Math.max(buf.readUInt32LE(s + 8), buf.readUInt32LE(s + 16));
      if (rva >= va && rva < va + vtam) return { inicio: rva - va + buf.readUInt32LE(s + 20), tam };
    }
  } catch {}
  return null;
}

/** Documento ou foto de uma mensagem (null se não tiver arquivo). */
function midiaDe(msg: Api.Message | undefined): { doc?: Api.Document; photo?: Api.Photo } | null {
  const m = msg?.media;
  if (m instanceof Api.MessageMediaDocument && m.document instanceof Api.Document) return { doc: m.document };
  if (m instanceof Api.MessageMediaPhoto && m.photo instanceof Api.Photo) return { photo: m.photo };
  return null;
}

/** id/hash salvos como texto (podem faltar em conversas antigas). */
const big = (v?: string) => bigInt(v || '0');

const prefixoRef = (ref: ChatRef | null | undefined): string => (ref ? `${ref.type}${ref.id || ''}` : 'tdc');

class TelegramStorage {
  apiId: number;
  apiHash: string;
  log: Log;
  client: TelegramClient;
  peer: Api.InputPeerChannel | null = null;
  _msgCache = new Map<string, { msg: Api.Message; at: number }>(); // "ref:msgId" -> mensagem
  _login: { phone: string; hash: string } | null = null;
  previas: Previas | null;
  _filaPrev: ItemFila[] = [];
  _naFila = new Set<string>();
  _trabalhando = 0;
  _regioes = new Map<string, Set<number>>(); // chave -> offsets de ícones de .exe

  constructor({ apiId, apiHash, session, log, cacheDir }: { apiId: string | number; apiHash: string; session?: string; log?: Log; cacheDir?: string }) {
    this.apiId = Number(apiId);
    this.apiHash = String(apiHash);
    this.log = log || (() => {});
    this.client = new TelegramClient(new StringSession(session || ''), this.apiId, this.apiHash, {
      connectionRetries: 10,
      autoReconnect: true,
      deviceModel: 'x-Disk',
      appVersion: APP_VERSION,
      systemVersion: 'Windows',
    });
    this.client.setLogLevel(LogLevel.ERROR);
    this.previas = cacheDir ? new Previas(cacheDir) : null;
  }

  sessionString(): string { return (this.client.session as StringSession).save(); }

  async connect(): Promise<void> { await this.client.connect(); }

  /** true = logado; false = sessão encerrada pelo Telegram; lança erro se for problema de rede. */
  async sessaoValida(): Promise<boolean> {
    try { await this.client.invoke(new Api.updates.GetState()); return true; }
    catch (e) {
      if (/AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED/.test(msgErro(e))) return false;
      throw e;
    }
  }

  async isAuthorized(): Promise<boolean> {
    try { return await this.client.checkAuthorization(); } catch { return false; }
  }

  async me(): Promise<{ id: string; name: string; username: string; phone: string }> {
    const u = await this.client.getMe();
    return { id: String(u.id), name: [u.firstName, u.lastName].filter(Boolean).join(' '), username: u.username || '', phone: u.phone || '' };
  }

  // ---------- Login em etapas (a interface pede telefone, código, senha 2FA) ----------
  async sendCode(phone: string): Promise<{ viaApp: boolean }> {
    const r = await this.client.sendCode({ apiId: this.apiId, apiHash: this.apiHash }, phone);
    this._login = { phone, hash: r.phoneCodeHash };
    return { viaApp: r.isCodeViaApp };
  }

  async signIn(code: string): Promise<{ needPassword: boolean }> {
    if (!this._login) throw new Error('Peça o código primeiro');
    try {
      const r = await this.client.invoke(new Api.auth.SignIn({
        phoneNumber: this._login.phone, phoneCodeHash: this._login.hash, phoneCode: String(code).trim(),
      }));
      if (r instanceof Api.auth.AuthorizationSignUpRequired) throw new Error('Esse número não tem conta no Telegram. Crie a conta no app do Telegram primeiro.');
      return { needPassword: false };
    } catch (e) {
      if (msgErro(e) === 'SESSION_PASSWORD_NEEDED') return { needPassword: true };
      throw e;
    }
  }

  /**
   * Login por QR Code (igual ao Telegram Desktop/TeleDrive). Chama onQr(url, expiraEm) a cada token novo.
   * Resolve {needPassword} quando o usuário escaneia; rejeita se cancelado.
   */
  async qrLogin(onQr: (url: string, expiraEm: number) => void | Promise<void>, cancel: Cancelamento): Promise<{ needPassword: boolean }> {
    let scanned = false;
    let wake: (() => void) | null = null;
    const handler = (u: unknown) => { if (u instanceof Api.UpdateLoginToken) { scanned = true; if (wake) wake(); } };
    const evRaw = new Raw({});
    this.client.addEventHandler(handler, evRaw);
    const exportar = () => this.client.invoke(new Api.auth.ExportLoginToken({ apiId: this.apiId, apiHash: this.apiHash, exceptIds: [] }));
    const tratar = async (r: Api.auth.TypeLoginToken): Promise<{ done: true } | { done: false; token: Api.auth.LoginToken }> => {
      if (r instanceof Api.auth.LoginTokenMigrateTo) {
        await this.client._switchDC(r.dcId);
        r = await this.client.invoke(new Api.auth.ImportLoginToken({ token: r.token }));
      }
      if (r instanceof Api.auth.LoginTokenSuccess) return { done: true };
      if (r instanceof Api.auth.LoginToken) return { done: false, token: r };
      throw new Error('Resposta inesperada no login por QR');
    };
    try {
      while (!cancel.cancelled) {
        let r: Api.auth.TypeLoginToken;
        try { r = await exportar(); }
        catch (e) { if (msgErro(e) === 'SESSION_PASSWORD_NEEDED') return { needPassword: true }; throw e; }
        const t = await tratar(r);
        if (t.done) return { needPassword: false };
        const tok = t.token;
        const url = 'tg://login?token=' + Buffer.from(tok.token).toString('base64url');
        await onQr(url, tok.expires * 1000);
        // espera escanear, expirar (renova) ou cancelar
        const ms = Math.max(5000, Math.min(tok.expires * 1000 - Date.now() - 2000, 30000));
        await new Promise<void>((res) => {
          let timer: NodeJS.Timeout | undefined;
          const acorda = () => { clearTimeout(timer); res(); };
          wake = acorda; cancel.wake = acorda;
          timer = setTimeout(acorda, ms);
        });
        wake = null;
        if (scanned) {
          scanned = false;
          try {
            const t2 = await tratar(await exportar());
            if (t2.done) return { needPassword: false };
          } catch (e) { if (msgErro(e) === 'SESSION_PASSWORD_NEEDED') return { needPassword: true }; throw e; }
        }
      }
      throw Object.assign(new Error('Login por QR cancelado'), { cancelled: true });
    } finally {
      this.client.removeEventHandler(handler, evRaw);
    }
  }

  async checkPassword(password: string): Promise<boolean> {
    const pwd = await this.client.invoke(new Api.account.GetPassword());
    const srp = await computeCheck(pwd, password);
    await this.client.invoke(new Api.auth.CheckPassword({ password: srp }));
    return true;
  }

  async logout(): Promise<void> {
    try { await this.client.invoke(new Api.auth.LogOut()); } catch {}
  }

  // ---------- Canal privado ----------
  /** Usa o canal salvo, procura um existente (marcado) ou cria um novo. */
  async ensureChannel(saved: CanalSalvo | null | undefined): Promise<CanalSalvo & { created: boolean }> {
    if (saved && saved.id && saved.hash) {
      this.peer = new Api.InputPeerChannel({ channelId: bigInt(saved.id), accessHash: bigInt(saved.hash) });
      try {
        await this.client.invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(saved.id), accessHash: bigInt(saved.hash) })] }));
        return { ...saved, created: false };
      } catch (e) {
        // só troca de canal se o Telegram disser que este não existe mais; erro de rede/flood sobe (o resume tenta de novo)
        if (!/CHANNEL_INVALID|CHANNEL_PRIVATE|CHANNEL_PUBLIC_GROUP_NA/.test(msgErro(e))) throw e;
        this.log('Canal salvo inválido, procurando...', (e as Error).message); this.peer = null;
      }
    }
    // procura nos diálogos um canal criado pelo app
    for await (const d of this.client.iterDialogs({ limit: 500 })) {
      const ent = d.entity;
      if (ent instanceof Api.Channel && ent.creator && ent.title === CHANNEL_TITLE && ent.accessHash) {
        try {
          const full = await this.client.invoke(new Api.channels.GetFullChannel({ channel: new Api.InputChannel({ channelId: ent.id, accessHash: ent.accessHash }) }));
          if ((full.fullChat.about || '').includes(CHANNEL_MARK)) {
            this.peer = new Api.InputPeerChannel({ channelId: ent.id, accessHash: ent.accessHash });
            return { id: ent.id.toString(), hash: ent.accessHash.toString(), title: ent.title, created: false };
          }
        } catch {}
      }
    }
    const ch = await this._novoCanal(CHANNEL_TITLE, `Armazenamento da unidade x-Disk. Não apague as mensagens daqui. ${CHANNEL_MARK}`);
    this.peer = new Api.InputPeerChannel({ channelId: ch.id, accessHash: ch.accessHash! });
    return { id: ch.id.toString(), hash: ch.accessHash!.toString(), title: ch.title, created: true };
  }

  private async _novoCanal(title: string, about: string): Promise<Api.Channel> {
    const res = await this.client.invoke(new Api.channels.CreateChannel({ title, about, broadcast: true }));
    const chats = res instanceof Api.Updates || res instanceof Api.UpdatesCombined ? res.chats : [];
    const ch = chats.find((c): c is Api.Channel => c instanceof Api.Channel);
    if (!ch || !ch.accessHash) throw new Error('O Telegram não devolveu o canal criado.');
    return ch;
  }

  private _inputChannel(ref: ChatRef): Api.InputChannel {
    return new Api.InputChannel({ channelId: big(ref.id), accessHash: big(ref.hash) });
  }

  // ---------- Envio ----------
  /** Envia um arquivo local como documento. Retorna {msgId, size}. */
  async uploadFile(localPath: string, displayName: string, caption: string, onProgress?: (frac: number) => void, ref?: ChatRef | null): Promise<{ msgId: number; size: number }> {
    const size = fs.statSync(localPath).size;
    const file = new CustomFile(displayName || path.basename(localPath), size, localPath);
    const msg = await this.client.sendFile(this._peerDe(ref), {
      file,
      caption: (caption || '').slice(0, 1000),
      forceDocument: true,
      workers: 8,
      progressCallback: onProgress ? (p: number) => onProgress(Number(p)) : undefined,
    });
    this._guardarMsg(prefixoRef(ref) + ':' + msg.id, msg);
    return { msgId: msg.id, size };
  }

  async deleteMessages(ids: number[], ref?: ChatRef | null): Promise<void> {
    const list = [...new Set(ids)].filter((x) => Number.isInteger(x));
    if (ref && ref.type !== 'channel') return; // só apaga nos canais do x-Disk
    const canal = ref ? this._inputChannel(ref) : this.peer;
    if (!canal) throw new Error('Canal do x-Disk não definido.');
    const pre = ref ? `channel${ref.id}` : 'tdc';
    for (let i = 0; i < list.length; i += 100) {
      const slice = list.slice(i, i + 100);
      await this.client.invoke(new Api.channels.DeleteMessages({ channel: canal, id: slice }));
      slice.forEach((id) => this._msgCache.delete(pre + ':' + id));
    }
  }

  // ---------- Pastas = canais privados ----------
  async criarCanal(titulo: string): Promise<ChatRef & { type: 'channel'; id: string; hash: string }> {
    const ch = await this._novoCanal(String(titulo).slice(0, 128), 'Pasta da unidade x-Disk. O que você enviar aqui aparece na pasta do computador. #x-disk-pasta');
    return { type: 'channel', id: ch.id.toString(), hash: ch.accessHash!.toString() };
  }

  async renomearCanal(ref: ChatRef, titulo: string): Promise<void> {
    await this.client.invoke(new Api.channels.EditTitle({ channel: this._inputChannel(ref), title: String(titulo).slice(0, 128) }));
  }

  /** Encaminha mensagens (sem reenviar o arquivo). Retorna os novos ids na mesma ordem. */
  async encaminhar(deRef: ChatRef | null, ids: number[], paraRef: ChatRef): Promise<(number | null)[]> {
    const r = await this.client.forwardMessages(this._peerDe(paraRef), { messages: ids, fromPeer: this._peerDe(deRef), dropAuthor: true, silent: true });
    return ids.map((_, i) => (r[i] && r[i].id) || null);
  }

  /** Para cada id, true se a mensagem ainda existe com arquivo. */
  async mensagensExistem(ref: ChatRef, ids: number[]): Promise<boolean[]> {
    const msgs = await this.client.getMessages(this._peerDe(ref), { ids });
    return ids.map((_, i) => { const m = msgs[i]; return !!(m && m.media && !(m instanceof Api.MessageEmpty)); });
  }

  async canalExiste(ref: ChatRef): Promise<boolean> {
    try {
      const r = await this.client.invoke(new Api.channels.GetChannels({ id: [this._inputChannel(ref)] }));
      const c = r.chats[0];
      return !!c && !(c instanceof Api.ChannelForbidden) && !('left' in c && c.left);
    } catch (e) {
      if (/CHANNEL_INVALID|CHANNEL_PRIVATE|CHANNEL_PUBLIC_GROUP_NA/.test(msgErro(e))) return false;
      return true; // erro de rede: na dúvida, não mexe
    }
  }

  /** Canais privados (não grupos) criados por você, menos o canal principal do x-Disk. */
  async meusCanais(): Promise<{ id: string; hash: string; title: string }[]> {
    const principal = this.peer ? this.peer.channelId.toString() : null;
    const lista: { id: string; hash: string; title: string }[] = [];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (!(e instanceof Api.Channel) || !e.broadcast || !e.creator || e.username || e.left || !e.accessHash) continue;
      if (e.id.toString() === principal) continue;
      lista.push({ id: e.id.toString(), hash: e.accessHash.toString(), title: e.title || 'Canal' });
    }
    return lista;
  }

  /** Todas as mensagens com arquivo de um canal, com id > minId. */
  async *varrerCanal(ref: ChatRef, minId: number): AsyncGenerator<ItemMidia & { msg: Api.Message }> {
    for await (const msg of this.client.iterMessages(this._peerDe(ref), { minId: minId || 0, waitTime: 1 })) {
      if (!msg || !msg.media) continue;
      yield { msg, info: infoMidia(msg) };
    }
  }

  // ---------- Leitura ----------
  /** InputPeer de uma conversa (ref salvo no índice) ou o canal do x-Disk. */
  _peerDe(ref: ChatRef | null | undefined): Api.TypeInputPeer {
    if (!ref) {
      if (!this.peer) throw new Error('Canal do x-Disk não definido.');
      return this.peer;
    }
    if (ref.type === 'self') return new Api.InputPeerSelf();
    if (ref.type === 'channel') return new Api.InputPeerChannel({ channelId: big(ref.id), accessHash: big(ref.hash) });
    if (ref.type === 'chat') return new Api.InputPeerChat({ chatId: big(ref.id) });
    if (ref.type === 'user') return new Api.InputPeerUser({ userId: big(ref.id), accessHash: big(ref.hash) });
    throw new Error('Conversa desconhecida');
  }

  private _guardarMsg(ck: string, msg: Api.Message): void {
    this._msgCache.delete(ck);
    this._msgCache.set(ck, { msg, at: Date.now() });
    if (this._msgCache.size > 5000) {
      const oldest = this._msgCache.keys().next().value;
      if (oldest !== undefined) this._msgCache.delete(oldest);
    }
  }

  /** Aceita o número da mensagem (canal do x-Disk) ou a parte do índice {msgId, chat, thumb}. */
  async _message(part: ParteRef, fresh?: boolean): Promise<Api.Message> {
    const ref = typeof part === 'object' ? part.chat : null;
    const msgId = typeof part === 'object' ? part.msgId : part;
    const ck = prefixoRef(ref) + ':' + msgId;
    const c = this._msgCache.get(ck);
    if (!fresh && c && Date.now() - c.at < 30 * 60 * 1000) return c.msg;
    const [msg] = await this.client.getMessages(this._peerDe(ref), { ids: [msgId] });
    if (!msg || !midiaDe(msg)) {
      throw Object.assign(new Error(`Mensagem ${msgId} não encontrada (foi apagada no Telegram?)`), { code: 'ENOENT' });
    }
    this._guardarMsg(ck, msg);
    return msg;
  }

  _localizacao(msg: Api.Message, part: ParteRef): { dcId: number; loc: Api.TypeInputFileLocation } {
    const m = midiaDe(msg);
    if (m?.doc) {
      const doc = m.doc;
      return { dcId: doc.dcId, loc: new Api.InputDocumentFileLocation({ id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference, thumbSize: '' }) };
    }
    if (!m?.photo) throw Object.assign(new Error('Mensagem sem arquivo'), { code: 'ENOENT' });
    const ph = m.photo;
    const thumb = (typeof part === 'object' && part.thumb) || maiorFoto(ph).type;
    return { dcId: ph.dcId, loc: new Api.InputPhotoFileLocation({ id: ph.id, accessHash: ph.accessHash, fileReference: ph.fileReference, thumbSize: thumb }) };
  }

  async _getChunk(part: ParteRef, offset: number, state: EstadoLeitura): Promise<Buffer> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const msg = await this._message(part, attempt > 0 && state.refRefresh);
        const { dcId: dcDoc, loc } = this._localizacao(msg, part);
        const dcId = state.dcId || dcDoc;
        const sender = await this.client.getSender(dcId);
        const r = await this.client.invokeWithSender(new Api.upload.GetFile({
          location: loc,
          offset: bigInt(offset),
          limit: CHUNK,
          precise: false,
          cdnSupported: false,
        }), sender);
        if (!(r instanceof Api.upload.File)) throw new Error('Arquivo em CDN não suportado');
        return Buffer.from(r.bytes);
      } catch (e) {
        const err = e as ErroTg;
        const m = err.errorMessage || '';
        if (err.code === 'ENOENT') throw e;
        if (m.startsWith('FILE_REFERENCE')) { state.refRefresh = true; continue; }
        if (err.newDc || m.startsWith('FILE_MIGRATE')) {
          const novoDc = err.newDc || Number(/_(\d+)$/.exec(m)?.[1]) || undefined;
          if (novoDc) { state.dcId = novoDc; continue; }
        }
        if (err.seconds) {
          if (err.seconds > 60) throw e;
          await new Promise((r) => setTimeout(r, err.seconds! * 1000));
          continue;
        }
        if (attempt < 4) { await new Promise((r) => setTimeout(r, 500 * (attempt + 1))); continue; }
        throw e;
      }
    }
    throw new Error('Falha ao baixar trecho');
  }

  // ---------- Cache de carregamento (prévias) ----------
  _chavePrev(part: ParteRef): string {
    const ref = typeof part === 'object' ? part.chat : null;
    const id = typeof part === 'object' ? part.msgId : part;
    return prefixoRef(ref) + ':' + id + (typeof part === 'object' && part.thumb ? ':' + part.thumb : '');
  }

  /** O 1º trecho de todo arquivo e o último (se o tamanho é conhecido) ficam guardados em disco. */
  _cacheavel(part: ParteRef, offset: number): boolean {
    if (!this.previas) return false;
    if (offset === 0) return true;
    const size = typeof part === 'object' ? part.size : 0;
    if (size && offset === Math.floor((size - 1) / CHUNK) * CHUNK) return true;
    const r = this._regioes.get(this._chavePrev(part));
    return !!r && r.has(offset);
  }

  /** Trechos com os ícones de um .exe (até 6 MB), a partir do 1º trecho. */
  _anotarRegiao(part: ParteRef, buf0: Buffer): number[] {
    const r = regiaoIconesPE(buf0);
    if (!r) return [];
    const size = typeof part === 'object' ? part.size : 0;
    const offs: number[] = [];
    for (let o = Math.floor(r.inicio / CHUNK) * CHUNK; o < r.inicio + r.tam && offs.length < 6; o += CHUNK) {
      if (o > 0 && (!size || o < size)) offs.push(o);
    }
    if (offs.length) {
      const ck = this._chavePrev(part);
      if (!this._regioes.has(ck) && this._regioes.size >= 2000) {
        const oldest = this._regioes.keys().next().value;
        if (oldest !== undefined) this._regioes.delete(oldest);
      }
      this._regioes.set(ck, new Set(offs));
    }
    return offs;
  }

  async _trecho(part: ParteRef, offset: number, state: EstadoLeitura): Promise<Buffer> {
    if (this.previas) { const b = await this.previas.ler(this._chavePrev(part), offset); if (b) { if (offset === 0) this._anotarRegiao(part, b); return b; } }
    const buf = await this._getChunk(part, offset, state);
    if (offset === 0 && this.previas) this._anotarRegiao(part, buf);
    if (this.previas && this._cacheavel(part, offset)) this.previas.gravar(this._chavePrev(part), offset, buf).catch(() => {});
    return buf;
  }

  /**
   * Ao abrir uma pasta: busca de uma vez os dados das mensagens e baixa em segundo plano o começo
   * dos arquivos que o Windows lê para miniaturas/propriedades (fotos, vídeos, músicas, PDF, Office, .exe).
   */
  preaquecer(arquivos: FileNode[]): void {
    if (!this.previas) return;
    const RE = /\.(jpe?g|png|gif|webp|bmp|heic|tiff?|mp4|mkv|mov|avi|wmv|webm|m4v|3gp|mp3|m4a|flac|wav|ogg|opus|pdf|docx?|xlsx?|pptx?|exe|dll|epub|psd|zip|apk)$/i;
    const FIM = /\.(mp4|mov|m4v|3gp|mkv|webm|avi|pdf|docx|xlsx|pptx|epub|zip|apk)$/i; // índice/sumário no fim do arquivo
    const novos: ItemFila[] = [];
    for (const f of arquivos.slice(0, 300)) {
      if (!RE.test(f.path) || !f.parts || !f.parts.length) continue;
      const pts = [{ part: f.parts[0]!, o: 0 }];
      const ult = f.parts[f.parts.length - 1]!;
      if (FIM.test(f.path) && ult.size > CHUNK) pts.push({ part: ult, o: Math.floor((ult.size - 1) / CHUNK) * CHUNK });
      for (const x of pts) {
        const k = this._chavePrev(x.part) + '@' + x.o;
        if (this._naFila.has(k)) continue;
        this._naFila.add(k);
        novos.push({ ...x, k });
      }
    }
    if (!novos.length) return;
    const comb = novos.concat(this._filaPrev);
    if (comb.length > 600) for (const d of comb.slice(600)) this._naFila.delete(d.k);
    this._filaPrev = comb.slice(0, 600); // pasta aberta agora tem prioridade
    this._aquecerMensagens(novos.map((x) => x.part)).catch(() => {}).finally(() => this._rodarFila());
  }

  async _aquecerMensagens(partes: Part[]): Promise<void> {
    const grupos = new Map<string, { ref: ChatRef | null; ids: number[] }>();
    for (const pt of partes) {
      const ref = pt.chat || null;
      const c = this._msgCache.get(prefixoRef(ref) + ':' + pt.msgId);
      if (c && Date.now() - c.at < 30 * 60 * 1000) continue;
      const g = JSON.stringify(ref);
      if (!grupos.has(g)) grupos.set(g, { ref, ids: [] });
      grupos.get(g)!.ids.push(pt.msgId);
    }
    for (const { ref, ids } of grupos.values()) {
      for (let i = 0; i < ids.length; i += 100) {
        const lote = ids.slice(i, i + 100);
        const msgs = await this.client.getMessages(this._peerDe(ref), { ids: lote });
        msgs.forEach((m) => {
          if (m && midiaDe(m)) this._guardarMsg(prefixoRef(ref) + ':' + m.id, m);
        });
      }
    }
  }

  _rodarFila(): void {
    while (this._trabalhando < 3 && this._filaPrev.length) {
      const x = this._filaPrev.shift()!;
      this._trabalhando++;
      (async () => {
        const buf = await this._trecho(x.part, x.o, {});
        if (x.o === 0) { // .exe: já busca também o pedaço onde ficam os ícones
          const extra = this._anotarRegiao(x.part, buf).map((o) => ({ part: x.part, o, k: this._chavePrev(x.part) + '@' + o }))
            .filter((y) => !this._naFila.has(y.k));
          extra.forEach((y) => this._naFila.add(y.k));
          this._filaPrev = extra.concat(this._filaPrev);
        }
      })().catch(() => {}).finally(() => { this._trabalhando--; this._naFila.delete(x.k); this._rodarFila(); });
    }
  }

  /** Lê bytes [start, end] (inclusivo) de uma parte. Gerador assíncrono de Buffers, com downloads em paralelo. */
  async *readRange(part: ParteRef, start: number, end: number): AsyncGenerator<Buffer> {
    if (end < start) return;
    const first = Math.floor(start / CHUNK) * CHUNK;
    const offsets: number[] = [];
    for (let o = first; o <= end; o += CHUNK) offsets.push(o);
    const state: EstadoLeitura = {};
    const pending: { o: number; p: Promise<Buffer> }[] = [];
    let next = 0;
    // O Windows lê só o começo de dezenas de arquivos para montar ícones/miniaturas: 1 pedaço por vez
    // até ficar claro que é uma leitura contínua (cópia/vídeo), aí baixa 4 em paralelo.
    let paralelo = 1, lidos = 0;
    // catch: leitura cancelada deixa trechos sem await (rejeição não tratada)
    const launch = () => { while (pending.length < paralelo && next < offsets.length) { const o = offsets[next++]!; const p = this._trecho(part, o, state); p.catch(() => {}); pending.push({ o, p }); } };
    launch();
    while (pending.length) {
      const { o, p } = pending.shift()!;
      const buf = await p;
      if (++lidos >= 2) paralelo = PARALLEL;
      launch();
      const s = Math.max(start - o, 0);
      const e = Math.min(end - o + 1, buf.length);
      if (s < e) yield buf.subarray(s, e);
      if (buf.length < CHUNK) break; // fim do arquivo
    }
  }

  // ---------- Sincronização: conversas e mídia ----------
  /** Mensagens Salvas + canais e grupos da conta (menos o canal do próprio x-Disk). */
  async listarConversas(): Promise<Conversa[]> {
    const meuCanal = this.peer ? this.peer.channelId.toString() : null;
    const lista: Conversa[] = [{ key: 'self', title: 'Mensagens Salvas', kind: 'salvas', ref: { type: 'self' }, criador: true }];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (e instanceof Api.Channel) {
        if (e.left || e.id.toString() === meuCanal || !e.accessHash) continue;
        lista.push({ key: 'c' + e.id, title: e.title || 'Sem nome', kind: e.megagroup ? 'grupo' : 'canal', ref: { type: 'channel', id: e.id.toString(), hash: e.accessHash.toString() }, criador: !!e.creator, admin: !!e.adminRights, privado: !e.username });
      } else if (e instanceof Api.Chat) {
        if (e.deactivated || e.left || e.migratedTo) continue;
        lista.push({ key: 'g' + e.id, title: e.title || 'Sem nome', kind: 'grupo', ref: { type: 'chat', id: e.id.toString() }, criador: !!e.creator, admin: !!e.adminRights, privado: true });
      }
    }
    return lista;
  }

  /** Percorre fotos, vídeos, arquivos e músicas de uma conversa com id > minId. */
  async *varrerMidia(ref: ChatRef, minId: number): AsyncGenerator<ItemMidia & { msg: Api.Message }> {
    const peer = ref.type === 'self' ? 'me' : this._peerDe(ref);
    const vistos = new Set<number>();
    const filtros = [new Api.InputMessagesFilterPhotoVideo(), new Api.InputMessagesFilterDocument(), new Api.InputMessagesFilterMusic()];
    for (const filter of filtros) {
      for await (const msg of this.client.iterMessages(peer, { filter, minId: minId || 0, waitTime: 1 })) {
        if (!msg || vistos.has(msg.id)) continue;
        vistos.add(msg.id);
        yield { msg, info: infoMidia(msg) };
      }
    }
  }

  // ---------- Backup do índice dentro do próprio canal ----------
  async backupIndex(json: IndexJSON, tmpDir: string): Promise<number> {
    const p = path.join(tmpDir, INDEX_FILE_NAME);
    fs.writeFileSync(p, JSON.stringify(json));
    const { msgId } = await this.uploadFile(p, INDEX_FILE_NAME, `${CHANNEL_MARK} índice rev ${json.rev}`);
    try { await this.client.invoke(new Api.messages.UpdatePinnedMessage({ peer: this._peerDe(null), id: msgId, silent: true })); } catch {}
    try { fs.unlinkSync(p); } catch {}
    return msgId;
  }

  /** Backups do índice no canal, do mais novo para o mais antigo. */
  async _mensagensIndice(): Promise<Api.Message[]> {
    const msgs = await this.client.getMessages(this._peerDe(null), { limit: 50, search: INDEX_FILE_NAME });
    return msgs.filter((m) => {
      const doc = midiaDe(m)?.doc;
      return doc?.attributes.find((a): a is Api.DocumentAttributeFilename => a instanceof Api.DocumentAttributeFilename)?.fileName === INDEX_FILE_NAME;
    }).sort((a, b) => b.id - a.id);
  }

  async _baixarIndice(m: Api.Message): Promise<IndexJSON> {
    const buf = await this.client.downloadMedia(m, {});
    if (!buf) throw new Error('Não consegui baixar o índice do canal.');
    return JSON.parse(Buffer.from(buf).toString('utf8')) as IndexJSON;
  }

  /** Procura o backup de índice mais recente no canal. Se for o mesmo de 'conhecido', não baixa. */
  async findLatestIndex(conhecido?: number | null): Promise<{ msgId: number; igual: true } | { msgId: number; igual?: false; data: IndexJSON } | null> {
    const best = (await this._mensagensIndice())[0];
    if (!best) return null;
    if (conhecido && best.id === conhecido) return { msgId: best.id, igual: true };
    return { msgId: best.id, data: await this._baixarIndice(best) };
  }

  /** Versões guardadas do índice (a legenda traz a revisão). */
  async versoesIndice(): Promise<{ msgId: number; data: number; rev: number | null }[]> {
    return (await this._mensagensIndice()).map((m) => ({ msgId: m.id, data: (m.date || 0) * 1000, rev: Number(/rev (\d+)/.exec(m.message || '')?.[1]) || null }));
  }

  async baixarIndice(msgId: number): Promise<IndexJSON> {
    const m = (await this._mensagensIndice()).find((x) => x.id === msgId);
    if (!m) throw Object.assign(new Error('Essa versão do índice não existe mais no canal.'), { code: 'ENOENT' });
    return this._baixarIndice(m);
  }

  /** Apaga os backups do índice além dos 'manter' mais novos (de qualquer computador). */
  async podarIndices(manter: number): Promise<void> {
    const velhos = (await this._mensagensIndice()).slice(manter).map((m) => m.id);
    if (velhos.length) await this.deleteMessages(velhos);
  }

  async disconnect(): Promise<void> { try { await this.client.disconnect(); } catch {} }
}

function maiorFoto(ph: Api.Photo): { type: string; size: number } {
  let melhor = { type: 'x', size: 0 };
  for (const sz of ph.sizes || []) {
    if (sz instanceof Api.PhotoStrippedSize || sz instanceof Api.PhotoPathSize || sz instanceof Api.PhotoCachedSize) continue;
    const tam = sz instanceof Api.PhotoSizeProgressive ? Math.max(...sz.sizes) : sz instanceof Api.PhotoSize ? sz.size : 0;
    if (sz.type && tam >= melhor.size) melhor = { type: sz.type, size: tam };
  }
  return melhor;
}

const EXT_MIME: Record<string, string> = { 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/x-matroska': '.mkv', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-flac': '.flac', 'audio/flac': '.flac', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf', 'application/zip': '.zip', 'application/vnd.android.package-archive': '.apk' };

function dataNome(msg: Api.Message): string {
  const d = new Date((msg.date || 0) * 1000);
  const z = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

/** Nome, tamanho e tipo do arquivo de uma mensagem; null se não for arquivo (figurinha, GIF, voz, vídeo redondo). */
function infoMidia(msg: Api.Message): MidiaInfo | null {
  const m = midiaDe(msg);
  if (!m) return null;
  if (m.photo) {
    const f = maiorFoto(m.photo);
    if (!f.size) return null;
    return { name: `foto_${dataNome(msg)}_${msg.id}.jpg`, size: f.size, mime: 'image/jpeg', thumb: f.type };
  }
  const doc = m.doc!;
  const at = <T extends Api.TypeDocumentAttribute>(cls: new (...a: never[]) => T): T | undefined => doc.attributes.find((a): a is T => a instanceof cls);
  if (at(Api.DocumentAttributeSticker) || at(Api.DocumentAttributeAnimated)) return null;
  const audio = at(Api.DocumentAttributeAudio);
  if (audio && audio.voice) return null;
  const video = at(Api.DocumentAttributeVideo);
  if (video && video.roundMessage) return null;
  const mime = doc.mimeType || '';
  let name = at(Api.DocumentAttributeFilename)?.fileName;
  if (!name && audio && (audio.performer || audio.title)) name = [audio.performer, audio.title].filter(Boolean).join(' - ') + (EXT_MIME[mime] || '.mp3');
  if (!name) name = `${video ? 'video' : audio ? 'audio' : 'arquivo'}_${dataNome(msg)}_${msg.id}${EXT_MIME[mime] || ''}`;
  return { name, size: Number(doc.size), mime };
}

export { regiaoIconesPE, infoMidia, TelegramStorage, CHANNEL_TITLE, INDEX_FILE_NAME };
