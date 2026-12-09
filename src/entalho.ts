// Entalho no topo da tela: detecção de jogos/vídeos em tela cheia (Windows) e envio rápido assíncrono.
import fs from 'fs';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';

export interface ProgressoEnvio {
  ativo: boolean;
  atual: number;
  total: number;
  nome: string;
  erro?: string;
}

const existe = async (p: string): Promise<boolean> => {
  try { await fs.promises.access(p); return true; }
  catch { return false; }
};

/** Escolhe um destino livre na raiz da unidade sem sobrescrever arquivos/pastas existentes. */
export async function destinoLivre(dirDestino: string, nomeOriginal: string): Promise<string> {
  const limpo = path.basename(nomeOriginal).replace(/[<>:"/\\|?*]/g, '_').trim() || 'arquivo';
  let cand = path.join(dirDestino, limpo);
  if (!(await existe(cand))) return cand;
  const ext = path.extname(limpo);
  const base = ext ? limpo.slice(0, -ext.length) : limpo;
  for (let i = 2; i < 1000; i++) {
    cand = path.join(dirDestino, `${base} (${i})${ext}`);
    if (!(await existe(cand))) return cand;
  }
  return path.join(dirDestino, `${base} (${Date.now()})${ext}`);
}

/** Copia arquivos e pastas recursivamente para a unidade montada usando apenas I/O assíncrono. */
export async function copiarParaUnidade(
  origens: string[],
  dirDestino: string,
  aoProgresso?: (p: ProgressoEnvio) => void,
): Promise<{ enviados: number; falhas: string[] }> {
  const validos: string[] = [];
  for (const raw of origens) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    try { await fs.promises.stat(raw); validos.push(raw); } catch {}
  }
  const total = validos.length;
  let enviados = 0;
  const falhas: string[] = [];
  const dstNorm = path.resolve(dirDestino).toLowerCase();
  for (let i = 0; i < total; i++) {
    const src = validos[i]!;
    const nome = path.basename(src);
    aoProgresso?.({ ativo: true, atual: i + 1, total, nome });
    try {
      const srcNorm = path.resolve(src).toLowerCase();
      const srcPrefix = srcNorm.endsWith(path.sep) ? srcNorm : srcNorm + path.sep;
      if (srcNorm === dstNorm || dstNorm.startsWith(srcPrefix)) {
        falhas.push(`${nome}: não é possível copiar uma pasta para dentro dela mesma.`);
        continue;
      }
      const dst = await destinoLivre(dirDestino, nome);
      await fs.promises.cp(src, dst, { recursive: true, force: false, errorOnExist: false });
      enviados++;
    } catch (e) {
      falhas.push(`${nome}: ${(e as Error).message}`);
    }
  }
  aoProgresso?.({ ativo: false, atual: total, total, nome: '', erro: falhas[0] });
  return { enviados, falhas };
}

// Script PowerShell leve (1 processo persistente) que verifica a cada 1,2s se há jogo ou vídeo em tela cheia.
const PS_FULLSCREEN = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class FsCheck {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  public static bool IsFullscreen() {
    int st = 0;
    if (SHQueryUserNotificationState(out st) == 0 && (st == 2 || st == 3 || st == 4)) return true;
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero || IsZoomed(h)) return false;
    var sb = new StringBuilder(64);
    GetClassName(h, sb, 64);
    string cls = sb.ToString();
    if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") return false;
    RECT r;
    if (!GetWindowRect(h, out r)) return false;
    var screenObj = System.Windows.Forms.Screen.FromHandle(h);
    if (!screenObj.Primary) return false;
    var scr = screenObj.Bounds;
    int style = GetWindowLong(h, -16);
    bool semTitulo = (style & 0x00C00000) == 0;
    return semTitulo && r.L <= scr.Left && r.T <= scr.Top && r.R >= scr.Right && r.B >= scr.Bottom;
  }
}
"@
$prev = -1
while ($true) {
  $v = if ([FsCheck]::IsFullscreen()) { 1 } else { 0 }
  if ($v -ne $prev) { $prev = $v; [Console]::Out.WriteLine($v); [Console]::Out.Flush() }
  Start-Sleep -Milliseconds 1200
}
`;

export class MonitorTelaCheia {
  private proc: ChildProcess | null = null;
  private onChange: (fs: boolean) => void;
  ativo = false;

  constructor(onChange: (fullscreen: boolean) => void) {
    this.onChange = onChange;
  }

  iniciar(): void {
    if (process.platform !== 'win32' || this.proc) return;
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const encoded = Buffer.from(PS_FULLSCREEN, 'utf16le').toString('base64');
    try {
      const p = spawn(ps, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      this.proc = p;
      let buf = '';
      p.stdout?.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const l of lines) {
          const t = l.trim();
          if (t === '1' || t === '0') {
            this.ativo = t === '1';
            this.onChange(this.ativo);
          }
        }
      });
      p.on('error', () => { this.proc = null; });
      p.on('exit', () => { this.proc = null; });
    } catch {
      this.proc = null;
    }
  }

  parar(): void {
    if (!this.proc) return;
    try { this.proc.kill(); } catch {}
    this.proc = null;
  }
}
