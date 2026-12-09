// Monta o servidor WebDAV local como letra de unidade.
// Modo principal: rclone + WinFsp (rápido, com cache, sem limite de tamanho).
// Modo reserva: cliente WebDAV nativo do Windows (net use) — limite de 50 MB por arquivo.
import { spawn, execFile, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export type ModoMontagem = 'rclone' | 'netuse';
export type Log = (...a: unknown[]) => void;

// SHA256 dos binários de vendor/ que vão no instalador. Ficam no asar (com integridade validada), não ao
// lado dos binários, para que trocar o .msi numa pasta gravável pelo usuário não passe na conferência.
// Ao atualizar rclone/WinFsp: rode `sha256sum vendor/*` e troque aqui.
export const HASHES_VENDOR: Record<string, string> = {
  'rclone.exe': 'acd80683e23151e93bbe0d6ffa74d26e542ec510332f630beecb9944f8d1a623',
  'winfsp.msi': '36ce01f9eedbbe6842b7fb4bedc79d7d4f71983e8aceb6877b46a07b331c7e19',
};

/** true se o arquivo tem o SHA256 esperado para o nome dele em HASHES_VENDOR. */
export async function hashConfere(arquivo: string): Promise<boolean> {
  const esperado = HASHES_VENDOR[path.basename(arquivo)];
  if (!esperado) return false;
  try {
    const h = crypto.createHash('sha256');
    for await (const c of fs.createReadStream(arquivo)) h.update(c as Buffer);
    return h.digest('hex') === esperado;
  } catch { return false; }
}

function winfspInstalled(): boolean {
  const candidates = [
    'C:\\Program Files (x86)\\WinFsp\\bin\\winfsp-x64.dll',
    'C:\\Program Files\\WinFsp\\bin\\winfsp-x64.dll',
  ];
  return candidates.some((p) => fs.existsSync(p));
}

// IMPORTANTE: nunca usar fs.*Sync em letras de unidade — este mesmo processo serve
// os arquivos da unidade montada e uma chamada síncrona trava tudo (deadlock).
const driveExists = (L: string): Promise<boolean> => new Promise((resolve) => {
  let done = false;
  const finish = (v: boolean) => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
  const t = setTimeout(() => finish(true), 3000); // sem resposta = considera ocupada
  fs.promises.access(`${L}:\\`).then(() => finish(true), (e: NodeJS.ErrnoException) => finish(e.code !== 'ENOENT'));
});

async function freeLetters(skip?: string | null): Promise<string[]> {
  const letters: string[] = [];
  for (let c = 68; c <= 90; c++) letters.push(String.fromCharCode(c));
  const used = await Promise.all(letters.map((L) => (L === skip ? true : driveExists(L))));
  return letters.filter((L, i) => !used[i]);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SYS32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');

export interface OpcoesMontagem { letter: string; port: number; token: string; label?: string; cacheSizeGB?: number }

class Mounter {
  rclonePath: string;
  cacheDir: string;
  log: Log;
  proc: ChildProcess | null = null;
  mode: ModoMontagem | null = null;
  letter: string | null = null;
  onUnexpectedExit?: (code: number | null) => void;

  constructor({ rclonePath, cacheDir, log }: { rclonePath: string; cacheDir: string; log?: Log }) {
    this.rclonePath = rclonePath;
    this.cacheDir = cacheDir;
    this.log = log || (() => {});
  }

  _emptyConf(): string { const p = path.join(this.cacheDir, 'rclone-vazio.conf'); if (!fs.existsSync(p)) fs.writeFileSync(p, ''); return p; }
  _pidFile(): string { return path.join(this.cacheDir, 'rclone.pid'); }

  /** Encerra eventual rclone.exe órfão deixado por fechamento forçado (ex.: Ctrl+C no dev). */
  async limparOrfao(): Promise<void> {
    const pf = this._pidFile();
    let pid = '';
    try { pid = fs.readFileSync(pf, 'utf8').trim(); } catch { return; }
    try { fs.rmSync(pf, { force: true }); } catch {}
    if (!/^\d+$/.test(pid)) return;
    const check = await this._run(path.join(SYS32, 'tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FI', 'IMAGENAME eq rclone.exe', '/NH']);
    if (check.ok && check.out.toLowerCase().includes('rclone.exe')) {
      this.log(`Encerrando unidade órfã anterior (rclone PID ${pid})...`);
      await this._run(path.join(SYS32, 'taskkill.exe'), ['/PID', pid, '/T', '/F']);
      await sleep(300);
    }
  }

  hasRclone(): boolean { return fs.existsSync(this.rclonePath); }

  /**
   * Arquivos gravados na unidade que o rclone ainda não enviou (write-back). Ficam marcados com
   * "Dirty": true nos metadados do cache; apagar o cache antes do envio perde esses arquivos.
   */
  async enviosPendentes(): Promise<number> {
    let nomes: string[];
    try { nomes = await fs.promises.readdir(path.join(this.cacheDir, 'vfsMeta'), { recursive: true }); } catch { return 0; }
    let n = 0;
    for (const rel of nomes) {
      try {
        const txt = await fs.promises.readFile(path.join(this.cacheDir, 'vfsMeta', rel), 'utf8');
        if (/"Dirty"\s*:\s*true/.test(txt)) n++;
      } catch {} // pasta (EISDIR) ou arquivo sumiu no meio
    }
    return n;
  }

  async mount({ letter, port, token, label, cacheSizeGB }: OpcoesMontagem): Promise<{ mode: ModoMontagem; letter: string }> {
    letter = String(letter || 'T').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1) || 'T';
    if (await driveExists(letter)) throw new Error(`A letra ${letter}: já está em uso. Escolha outra.`);
    if (this.hasRclone() && winfspInstalled()) return this._mountRclone({ letter, port, token, label, cacheSizeGB });
    if (!winfspInstalled()) this.log('WinFsp não encontrado — usando modo nativo do Windows (limite de 50 MB por arquivo).');
    return this._mountNetUse({ letter, port, token });
  }

  async _mountRclone({ letter, port, token, label, cacheSizeGB }: OpcoesMontagem): Promise<{ mode: ModoMontagem; letter: string }> {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    await this.limparOrfao();
    const args = [
      'mount', ':webdav:', `${letter}:`,
      `--webdav-url=http://127.0.0.1:${port}/`,
      '--webdav-vendor=other',
      '--vfs-cache-mode=full',
      `--vfs-cache-max-size=${cacheSizeGB || 10}G`,
      '--vfs-cache-max-age=168h',
      '--vfs-write-back=3s',
      '--vfs-read-chunk-size=16M',
      '--vfs-read-chunk-size-limit=256M',
      '--buffer-size=1M', // ícones/miniaturas leem pouco: não puxar 16 MB adiantados de cada arquivo
      '--dir-cache-time=10s',
      '--poll-interval=0',
      '--timeout=2h',
      '--contimeout=30s',
      '--low-level-retries=20',
      '--transfers=2',
      `--cache-dir=${this.cacheDir}`,
      `--volname=${label || 'x-Disk'}`,
      '-o', 'FileSystemName=x-Disk',
      '--log-level=NOTICE',
      '--links',
      '--no-checksum',
      `--config=${this._emptyConf()}`,
    ];
    this.log('Montando com rclone em', `${letter}:`);
    // token pelo ambiente: na linha de comando qualquer processo do PC conseguiria ler
    const proc = spawn(this.rclonePath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, RCLONE_WEBDAV_BEARER_TOKEN: token } });
    this.proc = proc;
    if (proc.pid) { try { fs.writeFileSync(this._pidFile(), String(proc.pid)); } catch {} }
    let lastErr = '';
    const onData = (d: Buffer) => { const s = d.toString().trim(); if (s) { lastErr = s; this.log('[rclone]', s); } };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    let exited = false;
    proc.on('exit', (code) => {
      exited = true;
      this.log('rclone saiu com código', code);
      try { fs.rmSync(this._pidFile(), { force: true }); } catch {}
      if (this.proc === proc) { this.proc = null; this.mode = null; this.letter = null; if (this.onUnexpectedExit) this.onUnexpectedExit(code); }
    });
    for (let i = 0; i < 60; i++) {
      if (exited) throw new Error('rclone não conseguiu montar: ' + lastErr);
      if (await driveExists(letter)) { this.mode = 'rclone'; this.letter = letter; return { mode: 'rclone', letter }; }
      await sleep(500);
    }
    await this.unmount();
    throw new Error('Tempo esgotado esperando a unidade aparecer. ' + lastErr);
  }

  _run(cmd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
    return new Promise((resolve) => execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout) + String(stderr) })));
  }

  async _mountNetUse({ letter, port, token }: Pick<OpcoesMontagem, 'letter' | 'port' | 'token'>): Promise<{ mode: ModoMontagem; letter: string }> {
    await this._run(path.join(SYS32, 'sc.exe'), ['start', 'WebClient']);
    const r = await this._run(path.join(SYS32, 'net.exe'), ['use', `${letter}:`, `http://127.0.0.1:${port}/${token ? token + '/' : ''}`, '/persistent:no']);
    if (!r.ok) throw new Error('Falha no modo nativo (net use): ' + r.out.trim() + '\nInstale o WinFsp (winfsp.dev) para o modo completo.');
    this.mode = 'netuse'; this.letter = letter;
    return { mode: 'netuse', letter };
  }

  async unmount(): Promise<void> {
    const letter = this.letter;
    if (this.mode === 'netuse' && letter) await this._run(path.join(SYS32, 'net.exe'), ['use', `${letter}:`, '/delete', '/y']);
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try { p.kill(); } catch {}
      // garante que o processo saiu (o WinFsp desmonta junto)
      await this._run(path.join(SYS32, 'taskkill.exe'), ['/PID', String(p.pid), '/T', '/F']);
      try { fs.rmSync(this._pidFile(), { force: true }); } catch {}
    }
    this.mode = null; this.letter = null;
  }
}

export { Mounter, winfspInstalled, freeLetters, driveExists };
