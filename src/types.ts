// Tipos compartilhados: formato do índice (indice.json e backup no canal).

/** Conversa onde está a mensagem; ausente = canal principal do x-Disk. */
export interface ChatRef {
  type: 'channel' | 'chat' | 'user' | 'self';
  id?: string;
  hash?: string;
}

/** Uma mensagem do Telegram com um pedaço (até 1,9 GB) de um arquivo. */
export interface Part {
  msgId: number;
  size: number;
  chat?: ChatRef;
  /** fotos: qual tamanho baixar */
  thumb?: string;
  /** mensagem num canal do x-Disk (pode ser apagada quando ficar órfã) */
  dono?: boolean;
}

export interface FileNode {
  path: string;
  type: 'file';
  size: number;
  parts: Part[];
  mtime: number;
  ctime: number;
  /** quando foi para a \Lixeira (some do Telegram 30 dias depois) */
  apagadoEm?: number;
}

export interface DirNode {
  path: string;
  type: 'dir';
  mtime: number;
  ctime: number;
}

export type IndexNode = FileNode | DirNode;

/** Conversa marcada na aba Sincronizar. */
export interface SyncChat {
  key: string;
  title: string;
  kind: string;
  ref: ChatRef;
  on: boolean;
  at?: number;
  lastId?: number;
  sinc?: number;
}

/** Pasta da raiz ligada a um canal privado. */
export interface PastaCanal {
  path: string;
  title: string;
  ref: ChatRef & { type: 'channel'; id: string };
  lastId: number;
  at: number;
  off?: boolean;
  apagado?: boolean;
}

export interface IndexMeta {
  sync?: { chats?: Record<string, SyncChat>; ultimo?: number };
  pastas?: Record<string, PastaCanal>;
  pastasMigradas?: boolean;
  [k: string]: unknown;
}

export interface IndexJSON {
  app?: string;
  version?: number;
  rev?: number;
  savedAt?: number;
  nodes?: IndexNode[];
  meta?: IndexMeta;
}

/** Nome, tamanho e tipo do arquivo de uma mensagem (telegram.ts: infoMidia). */
export interface MidiaInfo {
  name: string;
  size: number;
  mime: string;
  thumb?: string;
}

/** O mínimo de uma mensagem que a sincronização usa. */
export interface MsgBasica {
  id: number;
  date?: number;
  message?: string;
}

export interface ItemMidia {
  msg: MsgBasica;
  info: MidiaInfo | null;
}

/** config.json (os segredos apiHash/session ficam cifrados no disco; aqui já em texto, só na memória). */
export interface Config {
  apiId?: string;
  apiHash?: string;
  session?: string;
  channel?: { id: string; hash: string; title?: string } | null;
  letter?: string;
  cacheSizeGB?: number;
  lastBackupMsgId?: number | null;
  miniaturas?: boolean;
  syncAuto?: boolean;
  autoMount?: boolean;
  notificacoes?: boolean;
  entalho?: boolean;
  entalhoInvisivel?: boolean;
  entalhoEstilo?: 'entalho' | 'ilha';
  emocaoMascote?: string;
  trayHintShown?: boolean;
  winfspPerguntado?: boolean;
}

/** Erro com código errno, como os do Node (o WebDAV converte em status HTTP). */
export type ErroFs = Error & { code?: string };

export const erro = (msg: string, code: string): ErroFs => Object.assign(new Error(msg), { code });
