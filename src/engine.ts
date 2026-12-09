// Liga tudo: Telegram + índice + servidor local + montagem da unidade.
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import QRCode from 'qrcode';
import { IndexStore } from './index-store';
import { TelegramStorage, type Conversa } from './telegram';
import { DriveServer, type Atividade } from './webdav';
import { Mounter, winfspInstalled, freeLetters, driveExists, type ModoMontagem } from './mount';
import { lerChaveEmbutida, type ChaveApi } from './chave-api';
import { importarConversas, mesclarIndices, type Progresso } from './sync';
import { Pastas, type ItemListaPasta } from './pastas';
import { Miniaturas, type MiniaturasInfo } from './miniaturas';
import type { PreviasInfo } from './previas';
import type { Config, IndexJSON, Part, SyncChat } from './types';

function normalizaTelefone(p: unknown): string {
  const s = String(p || '').trim();
  const temMais = s.startsWith('+') || s.startsWith('00');
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2);
  if (!temMais) { d = d.replace(/^0+/, ''); if (d.length === 10 || d.length === 11) d = '55' + d; }
  // Brasil: tira o 0 antes do DDD (+55 0 92 ...) e confere o formato
  if (d.startsWith('55')) {
    d = '55' + d.slice(2).replace(/^0+/, '');
    const resto = d.slice(2);
    if (resto.length !== 10 && resto.length !== 11) throw new Error('Número incompleto. Digite DDD + número, ex.: +55 00 00000-0000');
  }
  if (d.length < 8) throw new Error('Número incompleto. Digite DDD + número, ex.: +55 00 00000-0000');
  return '+' + d;
}

/** '+5511987654321' -> '+55*******4321': o registro.log não guarda o número inteiro. */
const mascara = (tel: unknown): string => { const s = String(tel || ''); return s.length > 7 ? s.slice(0, 3) + '*'.repeat(s.length - 7) + s.slice(-4) : '****'; };

const VERSOES_INDICE = 10; // backups do índice mantidos no canal
const DIAS_LIXEIRA = 30;

const comTempo =<T>(p: Promise<T>, ms: number): Promise<T> => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('tempo esgotado')), ms))]);

const msgDe = (e: unknown): string => { const x = e as { errorMessage?: string; message?: string }; return x?.errorMessage || x?.message || String(e); };

export type Status = 'reconectando' | 'desconectado' | 'aguardando-qr' | 'aguardando-codigo' | 'aguardando-senha' | 'conectado' | 'montado';
export interface Usuario { id: string; name: string; username: string; phone: string }

export interface SyncInfo {
  rodando: boolean; progresso: Progresso | null; ultimo: number | null;
  marcadas: number; auto: boolean; ultimaBusca: number | null; pastas: ItemListaPasta[];
}

/** O que a tela recebe (IPC 'estado'). */
export interface Estado {
  status: Status;
  semRede: boolean;
  user: Usuario | null;
  hasApi: boolean;
  phone: string;
  qr: { dataUrl: string; expires: number } | null;
  channel: { title?: string } | null;
  mounted: { letter: string; mode: ModoMontagem | null } | null;
  letter: string;
  cacheSizeGB: number;
  freeLetters: string[];
  winfsp: boolean;
  rclone: boolean;
  stats: { files: number; dirs: number; bytes: number };
  activity: Atividade[];
  log: string[];
  dataDir: string;
  sync: SyncInfo;
  previas: PreviasInfo | null;
  miniaturas: MiniaturasInfo & { ligado: boolean };
}

class Engine {
  dataDir: string;
  config: Config;
  saveConfig: (cfg: Config) => void;
  logLines: string[] = [];
  log: (...a: unknown[]) => void;
  onState: (s: Estado) => void;
  onLoggedIn?: () => void;
  tg: TelegramStorage | null = null;
  index: IndexStore;
  server: DriveServer | null = null;
  mounter: Mounter;
  miniaturas: Miniaturas;
  user: Usuario | null = null;
  status: Status;
  pastas: Pastas;
  qr: Estado['qr'] = null;
  token = '';
  _phone = '';
  _letters: string[] | undefined;
  _semRede = false;
  _emitT: NodeJS.Timeout | undefined;
  _backupTimer: NodeJS.Timeout | null = null;
  _backupEmAndamento: Promise<void> | null = null;
  _backupPendente = false;
  _qrCancel: { cancelled: boolean; wake?: () => void } | null = null;
  _acordar: (() => void) | undefined;
  _fila: Promise<unknown> | undefined;
  _ultimaBusca: number | undefined;
  _sync: Promise<number> | null = null;
  _syncProg: Progresso | null = null;
  _parando = false;
  _tBusca: NodeJS.Timeout | undefined;
  _tSync: NodeJS.Timeout | undefined;
  _tSync1: NodeJS.Timeout | undefined;
  _tPastas: NodeJS.Timeout | undefined;
  _tPastas1: NodeJS.Timeout | undefined;
  _tLixeira: NodeJS.Timeout | undefined;

  /**
   * @param o.dataDir    pasta de dados (índice, cache, temporários)
   * @param o.saveConfig persiste config (segredos já cifrados pelo main)
   */
  constructor({ dataDir, rclonePath, config, saveConfig, log, onState }: {
    dataDir: string; rclonePath: string; config?: Config; saveConfig?: (cfg: Config) => void; log?: (line: string) => void; onState?: (s: Estado) => void;
  }) {
    this.dataDir = dataDir;
    this.config = config || {};
    this.saveConfig = saveConfig || (() => {});
    this.log = (...a: unknown[]) => {
      const line = `[${new Date().toLocaleTimeString('pt-BR')}] ` + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
      this.logLines.push(line); if (this.logLines.length > 300) this.logLines.shift();
      if (log) log(line);
      this._emit();
    };
    this.onState = onState || (() => {});
    this.index = new IndexStore(path.join(dataDir, 'indice.json'));
    this.mounter = new Mounter({ rclonePath, cacheDir: path.join(dataDir, 'cache'), log: this.log });
    this.mounter.onUnexpectedExit = () => {
      this.miniaturas.parar();
      if (this.status === 'montado') this.status = 'conectado';
      this.log('A unidade foi desmontada inesperadamente.');
      this._emit();
    };
    this.miniaturas = new Miniaturas({ dir: dataDir, index: this.index, letra: () => (this.mounter.mode === 'rclone' ? this.mounter.letter : null), log: this.log, onChange: () => this._emit() });
    this.status = this.config.session && this._api() ? 'reconectando' : 'desconectado';
    this.index.onChange = () => { this._scheduleBackup(); this._emit(); };
    this.index.onError = (e) => this.log('Erro ao salvar índice:', msgDe(e));
    this.pastas = new Pastas(this);
  }

  /** Telegram conectado (as ações da tela só chegam aqui depois do login). */
  _tg(): TelegramStorage {
    if (!this.tg) throw new Error('Conecte ao Telegram primeiro.');
    return this.tg;
  }

  async refreshLetters(): Promise<string[]> { this._letters = await freeLetters(this.mounter.letter); this._emit(); return this._letters; }

  _emit(): void { clearTimeout(this._emitT); this._emitT = setTimeout(() => this.onState(this.state()), 100); }

  state(): Estado {
    const s = this.index.stats();
    return {
      status: this.status,
      semRede: !!this._semRede,
      user: this.user,
      hasApi: !!this._api(),
      phone: this._phone || '',
      qr: this.qr,
      channel: this.config.channel ? { title: this.config.channel.title } : null,
      mounted: this.mounter.letter ? { letter: this.mounter.letter, mode: this.mounter.mode } : null,
      letter: this.mounter.letter || this.config.letter || this._letters?.[0] || '',
      cacheSizeGB: this.config.cacheSizeGB || 10,
      freeLetters: this._letters || [],
      winfsp: winfspInstalled(),
      rclone: this.mounter.hasRclone(),
      stats: s,
      activity: this._atividadeVisivel(),
      log: this.logLines.slice(-80),
      dataDir: this.dataDir,
      sync: this._syncInfo(),
      previas: this.tg && this.tg.previas ? this.tg.previas.info() : null,
      miniaturas: { ...this.miniaturas.info(), ligado: this.config.miniaturas !== false },
    };
  }

  /**
   * Transferências mostradas na tela. Leituras pequenas (o Windows montando ícones/miniaturas e o
   * pré-carregador) ficam ocultas: só aparece download de verdade (cópia, abrir arquivo grande).
   */
  _atividadeVisivel(): Atividade[] {
    if (!this.server) return [];
    const mini = this.miniaturas.atual ? this.miniaturas.atual.split('/').pop() : null;
    return [...this.server.active.values()].filter((a) => a.type !== 'baixando' || (a.name !== mini && a.done >= 8 * 1024 * 1024));
  }

  _newClient(session?: string): void {
    if (this.tg) this.tg.disconnect();
    const k = this._api();
    if (!k) throw new Error('Chave do app não configurada.');
    this.tg = new TelegramStorage({ apiId: k.apiId, apiHash: k.apiHash, session: session === undefined ? this.config.session : session, log: this.log, cacheDir: path.join(this.dataDir, 'previas') });
  }

  /** Salva api_id/api_hash informados na tela de login (apiHash é cifrado no disco via safeStorage). */
  salvarChaveApi(apiId: string, apiHash: string): Estado {
    const id = String(apiId || '').trim();
    const hash = String(apiHash || '').trim();
    if (!/^\d{3,12}$/.test(id) || !/^[a-f0-9]{32}$/i.test(hash)) {
      throw new Error('Informe um api_id numérico e um api_hash de 32 caracteres hexadecimais (de my.telegram.org).');
    }
    this.config.apiId = id;
    this.config.apiHash = hash;
    this.saveConfig(this.config);
    this.log('Chave do app (api_id/api_hash) configurada.');
    this._emit();
    return this.state();
  }

  /** Chave própria tem prioridade; senão usa a embutida no app. */
  _api(): ChaveApi | null {
    if (this.config.apiId && this.config.apiHash) return { apiId: this.config.apiId, apiHash: this.config.apiHash };
    return lerChaveEmbutida();
  }

  // ---------- Login por QR Code ----------
  async startQr(): Promise<{ needPassword: boolean } | { cancelled: true } | undefined> {
    if (this._qrCancel) return; // já rodando
    if (this.status === 'reconectando') return; // ainda entrando com o login salvo
    const cancel: { cancelled: boolean; wake?: () => void } = { cancelled: false };
    this._qrCancel = cancel;
    try {
      this._newClient('');
      const tg = this._tg();
      await tg.connect();
      this.status = 'aguardando-qr';
      this._emit();
      const r = await tg.qrLogin(async (url, expires) => {
        if (cancel.cancelled) return;
        const dataUrl = await QRCode.toDataURL(url, { margin: 1, width: 320, color: { dark: '#04121a', light: '#ffffff' } });
        this.qr = { dataUrl, expires };
        this._emit();
      }, cancel);
      this.qr = null;
      if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
      await this._afterLogin();
      return r;
    } catch (e) {
      this.qr = null;
      if ((e as { cancelled?: boolean }).cancelled) return { cancelled: true };
      if (this.status === 'aguardando-qr') this.status = 'desconectado';
      this._emit();
      throw e;
    } finally {
      if (this._qrCancel === cancel) this._qrCancel = null;
    }
  }

  cancelQr(): void {
    const c = this._qrCancel;
    if (!c) return;
    c.cancelled = true;
    if (c.wake) c.wake();
    this._qrCancel = null;
    this.qr = null;
    if (this.status === 'aguardando-qr') this.status = 'desconectado';
    this._emit();
  }

  /**
   * Ao abrir o app: entra com o login salvo. Sem internet (PC acabou de ligar), tenta de novo sozinho
   * até conseguir. Só pede login de novo se o Telegram disser que a sessão foi encerrada.
   */
  async resume(): Promise<boolean> {
    if (!this._api() || !this.config.session) { this.log(`Sem login salvo (chave: ${this._api() ? 'ok' : 'falta'}, sessão: ${this.config.session ? 'ok' : 'vazia'}). Mostrando login.`); this.status = 'desconectado'; this._emit(); return false; }
    this.log('Entrando com o login salvo...');
    this.status = 'reconectando';
    this._emit();
    // o status muda por fora (pararReconexao) enquanto este laço espera
    const reconectando = () => this.status === 'reconectando';
    for (let t = 0; reconectando(); t++) {
      try {
        this._newClient();
        const tg = this._tg();
        await comTempo(tg.connect(), 25000);
        const r = await comTempo(tg.sessaoValida(), 25000);
        if (r === false) {
          this.log('O Telegram encerrou esta sessão (removida em Dispositivos?). Entre de novo.');
          this.config.session = ''; this.saveConfig(this.config);
          this.status = 'desconectado'; this._emit();
          return false;
        }
        if (!reconectando()) return false;
        await this._afterLogin();
        return true;
      } catch (e) {
        if (!reconectando()) return false;
        const seg = Math.min(5 * (t + 1), 30);
        this._semRede = true;
        this.log(`Sem conexão com o Telegram (${msgDe(e)}). Tentando de novo em ${seg}s...`);
        this._emit();
        await new Promise<void>((res) => { this._acordar = res; setTimeout(res, seg * 1000); });
      } finally { this._semRede = reconectando() && this._semRede; }
    }
    return false;
  }

  cancelarLogin(): void {
    this.cancelQr();
    if (this.status === 'aguardando-codigo' || this.status === 'aguardando-senha' || this.status === 'aguardando-qr') {
      if (this.tg) { this.tg.disconnect(); this.tg = null; }
      this.status = 'desconectado';
      this._emit();
    }
  }

  /** "Entrar com outra conta" enquanto reconecta. */
  pararReconexao(): void {
    if (this.status !== 'reconectando') return;
    this.status = 'desconectado';
    if (this._acordar) this._acordar();
    if (this.tg) this.tg.disconnect();
    this._emit();
  }

  async sendCode(phone: unknown): Promise<{ viaApp: boolean }> {
    const tel = normalizaTelefone(phone);
    this.cancelQr();
    this._newClient('');
    const tg = this._tg();
    await tg.connect();
    const r = await tg.sendCode(tel);
    this.status = 'aguardando-codigo';
    this.log('Código enviado para', mascara(tel), r.viaApp ? '(no app do Telegram)' : '(por SMS)');
    this._emit();
    return r;
  }

  async signIn(code: string): Promise<{ needPassword: boolean }> {
    const r = await this._tg().signIn(code);
    if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
    await this._afterLogin();
    return r;
  }

  async checkPassword(pw: string): Promise<{ ok: true }> {
    await this._tg().checkPassword(pw);
    await this._afterLogin();
    return { ok: true };
  }

  async _afterLogin(): Promise<void> {
    const tg = this._tg();
    this.qr = null;
    this.config.session = tg.sessionString();
    // com tempo limite: se o Telegram não responder (ex.: app fechado à força há pouco), tenta de novo
    this.user = await comTempo(tg.me(), 30000);
    this.log('Conectado como', this.user.name || mascara(this.user.phone));
    const ch = await comTempo(tg.ensureChannel(this.config.channel), 60000);
    if (ch.created) this.log('Canal privado criado:', ch.title);
    else this.log('Usando canal:', ch.title || this.config.channel?.title);
    this.config.channel = { id: ch.id, hash: ch.hash, title: ch.title || this.config.channel?.title || 'x-Disk' };
    this.saveConfig(this.config);
    await this._loadIndex(ch.created);
    this.status = 'conectado';
    await this._startServer();
    this._iniciarTimers();
    this._emit();
    if (this.onLoggedIn) this.onLoggedIn();
  }

  async _loadIndex(fresh: boolean): Promise<void> {
    const hasLocal = this.index.load();
    if (fresh) { if (!hasLocal) this.index.saveNow(); return; }
    try {
      const remoto = await this._tg().findLatestIndex(hasLocal ? this.config.lastBackupMsgId : null);
      if (remoto && !remoto.igual) {
        if (!hasLocal) {
          this.index.fromJSON(remoto.data);
          this.index.saveNow();
          this._gravarBase(remoto.data);
          this.config.lastBackupMsgId = remoto.msgId;
          this.saveConfig(this.config);
          this.log(`Índice restaurado do Telegram (${this.index.stats().files} arquivos).`);
        } else this._aplicarRemoto(remoto);
      }
    } catch (e) { this.log('Não consegui ler o índice do canal:', (e as Error).message); }
    this.log(`Índice: ${this.index.stats().files} arquivos, ${this.index.stats().dirs} pastas.`);
  }

  // ---------- Vários computadores: o índice no canal é mesclado com o local ----------
  _arqBase(): string { return path.join(this.dataDir, 'indice-base.json'); }
  _lerBase(): IndexJSON | null { try { return JSON.parse(fs.readFileSync(this._arqBase(), 'utf8')) as IndexJSON; } catch { return null; } }
  _gravarBase(json: IndexJSON): void { try { fs.writeFileSync(this._arqBase(), JSON.stringify(json)); } catch {} }

  /** Junta o índice que outro computador salvou no canal com o deste computador. */
  _aplicarRemoto(remoto: { msgId: number; data: IndexJSON }): void {
    const { json, igualAoRemoto } = mesclarIndices(this._lerBase(), this.index.toJSON(), remoto.data);
    const antes = this.index.stats().files;
    this.index.fromJSON(json);
    this.index.saveNow();
    this._gravarBase(remoto.data);
    this.config.lastBackupMsgId = remoto.msgId;
    this.saveConfig(this.config);
    if (!igualAoRemoto) this.index.changed(); // envia a versão juntada
    const depois = this.index.stats().files;
    this.log(`Mudanças de outro computador aplicadas (${depois - antes >= 0 ? '+' : ''}${depois - antes} arquivos).`);
    this._emit();
  }

  _serial<T>(fn: () => Promise<T>): Promise<T> {
    const r = (this._fila || Promise.resolve()).then(fn, fn);
    this._fila = r.catch(() => {});
    return r;
  }

  /** Procura no canal um índice mais novo salvo por outro computador. */
  buscarMudancas(): Promise<boolean> {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return false;
      const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
      this._ultimaBusca = Date.now();
      if (!remoto || remoto.igual) { this._emit(); return false; }
      this._aplicarRemoto(remoto);
      return true;
    });
  }

  // ---------- Sincronização com as conversas do Telegram ----------
  _syncInfo(): SyncInfo {
    const sy = this.index.meta.sync || {};
    const chats = Object.values(sy.chats || {});
    return {
      rodando: !!this._sync, progresso: this._syncProg || null, ultimo: sy.ultimo || null,
      marcadas: chats.filter((c) => c.on).length, auto: this.config.syncAuto !== false, ultimaBusca: this._ultimaBusca || null,
      pastas: this.pastas.lista(),
    };
  }

  async listarConversas(): Promise<Conversa[]> {
    const tg = this._tg();
    const pastaIds = new Set(Object.values(this.index.meta.pastas || {}).map((e) => String(e.ref.id)));
    const lista = (await tg.listarConversas()).filter((c) => !(c.ref.type === 'channel' && (pastaIds.has(String(c.ref.id)) || (c.kind === 'canal' && c.criador && c.privado))));
    const salvas = this.index.meta.sync?.chats;
    for (const c of lista) {
      const s = salvas?.[c.key];
      c.on = s ? !!s.on : (!salvas && (c.kind === 'salvas' || c.criador)); // 1ª vez: Mensagens Salvas + o que é seu
      c.jaSincronizada = !!(s && s.lastId);
    }
    return lista;
  }

  salvarSync({ conversas, auto }: { conversas?: Pick<SyncChat, 'key' | 'title' | 'kind' | 'ref' | 'on'>[]; auto?: boolean }): SyncInfo {
    const meta = this.index.meta;
    meta.sync = meta.sync || {};
    const chats = meta.sync.chats = meta.sync.chats || {};
    for (const c of conversas || []) {
      if (c.key === '__proto__' || c.key === 'constructor' || c.key === 'prototype') continue;
      const old = Object.hasOwn(chats, c.key) ? chats[c.key] : undefined; // a chave vem da tela
      if (old && !!old.on === !!c.on && old.title === c.title) continue;
      if (!old && !c.on) continue;
      chats[c.key] = { ...(old || {}), key: c.key, title: c.title, kind: c.kind, ref: c.ref, on: !!c.on, at: Date.now() };
    }
    if (auto !== undefined) { this.config.syncAuto = !!auto; this.saveConfig(this.config); }
    this.index.changed();
    return this._syncInfo();
  }

  /** Traz para a unidade os arquivos novos das conversas marcadas. */
  sincronizar(): Promise<number> {
    if (this._sync) return this._sync;
    this._sync = (async () => {
      try {
        await this.buscarMudancas().catch((e) => this.log('Não consegui buscar mudanças:', (e as Error).message));
        await this.cicloPastas(true).catch((e) => this.log('Pastas:', msgDe(e)));
        const chats = Object.values(this.index.meta.sync?.chats || {}).filter((c) => c.on);
        if (!chats.length) { this.index.meta.sync = this.index.meta.sync || {}; this.index.meta.sync.ultimo = Date.now(); this.index.changed(); return 0; }
        this.log(`Sincronizando ${chats.length} conversa(s)...`);
        this._emit();
        const n = await importarConversas(this._tg(), this.index, chats, {
          log: this.log,
          progresso: (pr) => { this._syncProg = pr; this._emit(); },
          cancelado: () => this._parando,
        });
        this.index.meta.sync!.ultimo = Date.now();
        this.index.changed();
        this.log(`Sincronização concluída: ${n} arquivo(s) novo(s) na unidade (pasta Telegram).`);
        return n;
      } catch (e) {
        this.log('Falha na sincronização:', msgDe(e));
        throw e;
      } finally { this._sync = null; this._syncProg = null; this._emit(); }
    })();
    return this._sync;
  }

  _iniciarTimers(): void {
    this._pararTimers();
    this._parando = false;
    this._tBusca = setInterval(() => { if (!this._sync) this.buscarMudancas().catch((e) => this.log('Busca de mudanças falhou:', (e as Error).message)); }, 60 * 1000);
    const auto = () => { if (this.config.syncAuto !== false && this._syncInfo().marcadas) this.sincronizar().catch(() => {}); };
    this._tSync = setInterval(auto, 15 * 60 * 1000);
    this._tSync1 = setTimeout(auto, 20 * 1000);
    const pastas = () => { if (!this._sync) this.cicloPastas(false).catch((e) => this.log('Pastas:', msgDe(e))); };
    this._tPastas = setInterval(pastas, 2 * 60 * 1000);
    this._tPastas1 = setTimeout(pastas, 10 * 1000);
    this._tLixeira = setInterval(() => { this.esvaziarLixeira(DIAS_LIXEIRA).catch((e) => this.log('Lixeira:', msgDe(e))); }, 60 * 60 * 1000);
  }

  /** Pastas = canais: cria canais de pastas novas, detecta canais novos, traz o que chegou nos canais. */
  cicloPastas(completo: boolean): Promise<void> {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return;
      const meta = this.index.meta;
      if (!meta.pastasMigradas) { // versões antigas: as pastas que já existiam também ganham canal
        for (const n of this.index.list('/')) if (n.type === 'dir') { const t = this.pastas.topo(n.path); if (t) this.pastas.pendentes.add(t); }
        meta.pastasMigradas = true;
        this.index.changed();
      }
      await this.pastas.processarPendentes();
      await this.pastas.detectar();
      await this.pastas.importar();
      if (completo) await this.pastas.verificarApagados();
      this._emit();
    });
  }

  reativarPasta(chave: string): SyncInfo {
    const e = this.pastas.reativar(chave);
    this.log(`Pasta ${e.path} de volta na unidade (canal "${e.title}").`);
    this.cicloPastas(false).catch(() => {});
    return this._syncInfo();
  }

  /** Apaga do Telegram as mensagens que nenhum arquivo usa mais (só nos canais do x-Disk). */
  async apagarOrfas(partes: Part[]): Promise<void> { if (this.server && partes && partes.length) await this.server._deleteOrphans(partes); }

  _pararTimers(): void {
    this._parando = true;
    clearInterval(this._tBusca); clearInterval(this._tSync); clearTimeout(this._tSync1); clearInterval(this._tPastas); clearTimeout(this._tPastas1); clearInterval(this._tLixeira);
  }

  async _startServer(): Promise<void> {
    if (this.server) return;
    this.token = crypto.randomBytes(24).toString('hex');
    const pa = this.pastas;
    this.server = new DriveServer({
      index: this.index, storage: this._tg(), tmpDir: path.join(this.dataDir, 'temp'), token: this.token, log: this.log, onActivity: () => this._emit(),
      ganchos: { canalPara: (p) => pa.canalPara(p), aoCriarPasta: (p) => pa.aoCriarPasta(p), aoMover: (a, b, c) => pa.aoMover(a, b, c), antesDeApagar: (p) => pa.antesDeApagar(p), aoListar: (arqs) => { if (this.tg) this.tg.preaquecer(arqs); this.miniaturas.priorizar(arqs); } },
    });
    await this.server.listen(0);
    this.log('Servidor local pronto na porta', this.server.port);
  }

  async mount(letter?: unknown): Promise<Estado> {
    if (!this.server) throw new Error('Conecte ao Telegram primeiro.');
    if (this.mounter.letter) return this.state();
    let alvo: string;
    if (letter) {
      if (!/^[D-Z]$/i.test(String(letter))) throw new Error('Letra de unidade inválida.');
      alvo = String(letter).toUpperCase();
      this.config.letter = alvo; this.saveConfig(this.config);
    } else {
      // automático: usa a letra salva se estiver livre; senão pega a 1ª letra disponível (D..Z)
      const livres = await freeLetters();
      const pref = this.config.letter && /^[D-Z]$/.test(this.config.letter) ? this.config.letter : null;
      alvo = pref && livres.includes(pref) ? pref : (livres[0] || '');
      if (!alvo) throw new Error('Nenhuma letra de unidade disponível (D: a Z:).');
    }
    const r = await this.mounter.mount({ letter: alvo, port: this.server.port, token: this.token, label: 'x-Disk', cacheSizeGB: this.config.cacheSizeGB });
    this.status = 'montado';
    if (r.mode === 'rclone' && this.config.miniaturas !== false) this.miniaturas.iniciar();
    this.log(`Unidade ${r.letter}: montada (${r.mode === 'rclone' ? 'modo completo' : 'modo nativo'}).`);
    this._emit();
    return this.state();
  }

  /** Troca a letra da unidade: se já estiver montada, desmonta e remonta na nova letra. */
  async trocarLetra(letter: unknown): Promise<Estado> {
    const L = String(letter || '').toUpperCase();
    if (!/^[D-Z]$/.test(L)) throw new Error('Letra de unidade inválida.');
    const anterior = this.mounter.letter;
    if (anterior === L) return this.state();
    if (!anterior) {
      this.config.letter = L;
      this.saveConfig(this.config);
      this._emit();
      return this.state();
    }
    if (await driveExists(L)) throw new Error(`A letra ${L}: já está em uso. Escolha outra.`);
    await this.unmount();
    try {
      await this.mount(L);
      await this.refreshLetters();
      return this.state();
    } catch (err) {
      await this.mount(anterior).catch(() => {});
      await this.refreshLetters().catch(() => {});
      throw err;
    }
  }

  async unmount(): Promise<void> {
    this.miniaturas.parar();
    await this.mounter.unmount();
    if (this.status === 'montado') this.status = 'conectado';
    this.log('Unidade desmontada.');
    this._emit();
  }

  async limparPrevias(): Promise<void> {
    if (this.tg && this.tg.previas) await this.tg.previas.limpar();
    this.log('Cache de carregamento limpo.');
    this._emit();
  }

  /** Liga/desliga o pré-carregamento de ícones e miniaturas. */
  setMiniaturas(ligado: unknown): void {
    this.config.miniaturas = !!ligado;
    this.saveConfig(this.config);
    if (!ligado) this.miniaturas.parar();
    else if (this.mounter.mode === 'rclone') this.miniaturas.iniciar(2000);
    this._emit();
  }

  setCacheSize(gb: unknown): void {
    this.config.cacheSizeGB = Math.max(1, Math.min(500, Number(gb) || 10));
    this.saveConfig(this.config);
    this._emit();
  }

  _scheduleBackup(): void {
    if (this._backupTimer) clearTimeout(this._backupTimer);
    this._backupTimer = setTimeout(() => this.backupNow().catch((e) => this.log('Falha no backup do índice:', (e as Error).message)), 30000);
  }

  backupNow(): Promise<void> {
    const tg = this.tg;
    if (!tg || !tg.peer) return Promise.resolve();
    if (this._backupEmAndamento) {
      this._backupPendente = true;
      return this._backupEmAndamento.then(() => (this._backupPendente ? this.backupNow() : undefined));
    }
    this._backupPendente = false;
    const pr = this._serial(async () => {
      // antes de salvar, junta o que outro computador tenha mudado (para não apagar o trabalho dele)
      try {
        const remoto = await tg.findLatestIndex(this.config.lastBackupMsgId);
        if (remoto && !remoto.igual) this._aplicarRemoto(remoto);
      } catch (e) { this.log('Não consegui conferir o índice do canal:', (e as Error).message); }
      if (this._backupTimer) clearTimeout(this._backupTimer);
      this._backupTimer = null;
      const json = this.index.toJSON();
      const id = await tg.backupIndex(json, path.join(this.dataDir, 'temp'));
      this.config.lastBackupMsgId = id;
      this.saveConfig(this.config);
      this._gravarBase(json);
      // guarda as últimas versões: dá para voltar atrás se o índice estragar (Conta & Dados → Restaurar)
      await tg.podarIndices(VERSOES_INDICE).catch(() => {});
      this.log('Índice salvo no Telegram (rev', json.rev + ').');
    }).finally(() => {
      if (this._backupEmAndamento === pr) this._backupEmAndamento = null;
    });
    this._backupEmAndamento = pr;
    return pr;
  }

  /** Apaga de vez (inclusive no Telegram) o que está na lixeira há mais de 'dias' (0 = tudo). Retorna quantos. */
  async esvaziarLixeira(dias = 0): Promise<number> {
    if (!this.server) throw new Error('Conecte ao Telegram primeiro.');
    const { partes, itens } = this.index.esvaziarLixeira(dias ? Date.now() - dias * 86400000 : Infinity);
    if (itens) this.index.changed();
    await this.apagarOrfas(partes);
    if (itens) this.log(`Lixeira: ${itens} item(ns) apagado(s) de vez.`);
    return itens;
  }

  versoesIndice(): Promise<{ msgId: number; data: number; rev: number | null }[]> { return this._tg().versoesIndice(); }

  /**
   * Volta a unidade para uma versão salva do índice. Não apaga mensagens: arquivos que só existem nas
   * versões mais novas somem da unidade, mas voltam se você restaurar uma versão mais nova depois.
   */
  restaurarIndice(msgId: unknown): Promise<Estado> {
    const id = Number(msgId);
    if (!Number.isInteger(id) || id <= 0) throw new Error('Versão inválida.');
    return this._serial(async () => {
      const tg = this._tg();
      const data = await tg.baixarIndice(id);
      const rev = this.index.rev;
      this.index.fromJSON(data);
      this.index.rev = Math.max(rev, this.index.rev); // changed() soma 1: vira a versão mais nova para os outros PCs
      this.index.changed();
      this.log(`Índice restaurado (rev ${data.rev}, ${this.index.stats().files} arquivos).`);
      return this.state();
    });
  }

  async logout(): Promise<void> {
    // o logout apaga o cache do rclone: o que ainda não subiu para o Telegram se perderia
    const enviando = this.server ? [...this.server.active.values()].filter((a) => a.type !== 'baixando').length : 0;
    const pendentes = enviando + await this.mounter.enviosPendentes();
    if (pendentes) {
      throw new Error(`Ainda há ${pendentes} arquivo(s) para enviar ao Telegram. Deixe a unidade montada até o envio terminar e tente sair de novo.`);
    }
    await this.shutdown();
    if (this.tg) {
      await this.tg.connect().catch(() => {});
      await this.tg.logout();
      await this.tg.disconnect();
      if (this.tg.previas) await this.tg.previas.limpar().catch(() => {});
      this.tg = null;
    }
    this.pastas.limpar();
    this.miniaturas.limpar();
    this.config.session = ''; this.config.channel = null; this.config.lastBackupMsgId = null;
    this.saveConfig(this.config);
    for (const p of [
      path.join(this.dataDir, 'indice.json'),
      path.join(this.dataDir, 'indice.json.tmp'),
      this._arqBase(),
      path.join(this.dataDir, 'previas'),
      path.join(this.dataDir, 'cache'),
      path.join(this.dataDir, 'temp'),
    ]) {
      try { fs.rmSync(p, { recursive: true, force: true }); } catch {}
    }
    this.index._reset();
    this.index.rev = 0;
    this._ultimaBusca = undefined;
    this._semRede = false;
    this._phone = '';
    this.qr = null;
    this.user = null; this.status = 'desconectado';
    this._emit();
  }

  async shutdown(): Promise<void> {
    this._pararTimers();
    this.miniaturas.parar();
    await this.mounter.unmount().catch(() => {});
    if (this._backupEmAndamento) await this._backupEmAndamento.catch(() => {});
    if (this.index.rev && (this._backupTimer || this._backupPendente)) {
      if (this._backupTimer) clearTimeout(this._backupTimer);
      this._backupTimer = null;
      this._backupPendente = false;
      await this.backupNow().catch(() => {});
    }
    try { this.index.saveNow(); } catch {}
    if (this.server) { await this.server.close(); this.server = null; }
    if (this.status === 'montado') this.status = 'conectado';
  }
}

export { Engine, normalizaTelefone, mascara };
