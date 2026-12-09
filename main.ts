import { app, BrowserWindow, ipcMain, Tray, Menu, shell, safeStorage, nativeImage, dialog, Notification, screen, type IpcMainInvokeEvent } from 'electron';
import path from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import { Engine, type Estado } from './src/engine';
import { winfspInstalled, hashConfere } from './src/mount';
import { montarToastXml } from './src/notificar';
import { copiarParaUnidade, MonitorTelaCheia, type ProgressoEnvio } from './src/entalho';
import type { Config, SyncChat } from './src/types';

// o código compilado roda de out/; renderer, assets e vendor ficam na raiz do projeto
const ROOT = path.join(__dirname, '..');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const APP_ID = app.isPackaged ? 'com.xdisk.app' : 'com.xdisk.dev';
app.setName('x-Disk');
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

// Versão portátil: guarda tudo ao lado do .exe
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
const dataDir = portableDir ? path.join(portableDir, 'x-Disk-dados') : path.join(app.getPath('userData'), 'dados');
fs.mkdirSync(dataDir, { recursive: true });
const configFile = path.join(dataDir, 'config.json');
const rclonePath = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'rclone.exe') : path.join(ROOT, 'vendor', 'rclone.exe');
const unpackedAssets = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets') : path.join(ROOT, 'assets');
const iconPath = path.join(unpackedAssets, 'icon.ico');
const iconPngPath = path.join(unpackedAssets, 'icon.png');
const iconeApp = (): Electron.NativeImage => {
  const img = nativeImage.createFromPath(iconPath);
  return img.isEmpty() ? nativeImage.createFromPath(iconPngPath) : img;
};
const winfspMsi = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'winfsp.msi') : path.join(ROOT, 'vendor', 'winfsp.msi');

// ---------- Config com segredos cifrados (safeStorage / DPAPI do Windows) ----------
const SECRET_KEYS = ['apiHash', 'session'] as const;
type ConfigDisco = Config & { apiHashEnc?: string; sessionEnc?: string };

// Registro em arquivo (dados\registro.log) — ajuda a entender problemas sem precisar de console.
const arqRegistro = path.join(dataDir, 'registro.log');
function registrar(line: string): void {
  try {
    const st = fs.statSync(arqRegistro);
    if (st.size > 1024 * 1024) fs.renameSync(arqRegistro, arqRegistro + '.1');
  } catch {}
  try { fs.appendFileSync(arqRegistro, line + '\r\n'); } catch {}
}

let saveChain: Promise<void> = Promise.resolve();

async function loadConfig(): Promise<Config> {
  let raw: ConfigDisco = {};
  try { raw = JSON.parse(fs.readFileSync(configFile, 'utf8')) as ConfigDisco; } catch (e) { const err = e as NodeJS.ErrnoException; if (err.code !== 'ENOENT') registrar('config.json ilegível: ' + err.message); }
  const cfg: ConfigDisco = { ...raw };
  const cifra = await safeStorage.isAsyncEncryptionAvailable();
  registrar(`--- Iniciando v${app.getVersion()} (${app.isPackaged ? 'instalado' : 'dev'}) dados=${dataDir} cifra=${cifra}`);
  let reencrypt = false;
  for (const k of SECRET_KEYS) {
    const enc = raw[`${k}Enc`];
    if (enc) {
      try {
        const dec = await safeStorage.decryptStringAsync(Buffer.from(enc, 'base64'));
        cfg[k] = dec.result;
        if (dec.shouldReEncrypt) reencrypt = true;
        registrar(`${k}: lido (${cfg[k]!.length})`);
      } catch (e) { cfg[k] = ''; registrar(`${k}: NÃO consegui decifrar: ${(e as Error).message}`); }
      delete cfg[`${k}Enc`];
    } else registrar(`${k}: ${raw[k] ? 'em texto' : 'não salvo'}`);
  }
  // versões antigas podem ter salvo em texto, ou o Windows rotacionou a chave: recifra agora
  if (reencrypt || SECRET_KEYS.some((k) => raw[k])) saveConfig(cfg);
  return cfg;
}
function saveConfig(cfg: Config): void {
  const snap: ConfigDisco = { ...cfg };
  saveChain = saveChain.then(async () => {
    const out: ConfigDisco = { ...snap };
    const cifra = await safeStorage.isAsyncEncryptionAvailable();
    for (const k of SECRET_KEYS) {
      // sem cifra do Windows o segredo fica só na memória: o login vale até fechar o app
      const v = out[k];
      if (v && cifra) out[`${k}Enc`] = (await safeStorage.encryptStringAsync(v)).toString('base64');
      delete out[k];
    }
    if (!cifra && SECRET_KEYS.some((k) => snap[k])) registrar('Cifra do Windows indisponível: login não foi salvo em disco.');
    const tmp = configFile + '.tmp';
    const payload = JSON.stringify(out, null, 2);
    try {
      fs.writeFileSync(tmp, payload);
      try {
        fs.renameSync(tmp, configFile);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
          try { fs.writeFileSync(configFile, payload); } finally { try { fs.rmSync(tmp, { force: true }); } catch {} }
        } else {
          try { fs.rmSync(tmp, { force: true }); } catch {}
          throw e;
        }
      }
    } catch (e) {
      registrar('Erro ao salvar config.json: ' + (e as Error).message);
    }
  }).catch(() => {});
}

let win: BrowserWindow | null = null;
let notchWin: BrowserWindow | null = null;
let notchVisivel = false;
let notchAberto = false;
let notchUploadCount = 0;
let engineOcupado = false;
const notchOcupado = (): boolean => notchUploadCount > 0 || engineOcupado;
let emTelaCheia = false;
let sensorTopoTimer: NodeJS.Timeout | null = null;
let ocultarTimer: NodeJS.Timeout | null = null;
let entrarDesde = 0;
let hoverCompactoDesde = 0;
let foraDesde = 0;
let tray: Tray | null = null;
let engine: Engine | null = null;
let quitting = false;
let config: Config = {};

/** O engine existe desde o app.whenReady; os IPC só chegam depois da janela, criada lá. */
const eng = (): Engine => { if (!engine) throw new Error('Ainda iniciando.'); return engine; };

function send(ch: string, data: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(ch, data);
  if (ch === 'estado' && notchWin && !notchWin.isDestroyed()) notchWin.webContents.send(ch, data);
}
function sendNotch(ch: string, data: unknown): void {
  if (notchWin && !notchWin.isDestroyed()) notchWin.webContents.send(ch, data);
}

function mostrar(): void {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  // no Windows, janelas não-focáveis (como o entalho) precisam do breve alwaysOnTop para furar o foreground lock
  win.setAlwaysOnTop(true);
  win.focus();
  win.setAlwaysOnTop(false);
}

// ---------- Entalho flutuante no topo da tela (Entalho ou Ilha estilo macOS) ----------
const entalhoInvisivel = (): boolean => config.entalhoInvisivel !== false;
const entalhoEstilo = (): 'entalho' | 'ilha' => (config.entalhoEstilo === 'ilha' ? 'ilha' : 'entalho');
const EMOCOES_VALIDAS = new Set(['auto', 'normal', 'feliz', 'rindo', 'apaixonado', 'descolado', 'surpreso', 'pensando', 'bravo', 'triste', 'dormindo', 'sucesso']);
const emocaoMascote = (): string => (config.emocaoMascote && EMOCOES_VALIDAS.has(config.emocaoMascote) ? config.emocaoMascote : 'auto');

function boundsEntalho(aberto: boolean): { x: number; y: number; width: number; height: number } {
  const b = screen.getPrimaryDisplay().bounds;
  const margemIlha = entalhoEstilo() === 'ilha' ? 12 : 0;
  const width = aberto ? 476 : (notchOcupado() ? 216 : 116);
  const height = (aberto ? (notchOcupado() ? 244 : 198) : 44) + margemIlha;
  const x = b.x + Math.round((b.width - width) / 2);
  return { x, y: b.y, width, height };
}

function posicionarEntalho(aberto: boolean): void {
  if (!notchWin || notchWin.isDestroyed()) return;
  notchWin.setBounds(boundsEntalho(aberto), false);
}

function enviarModoEntalho(visivel = true): void {
  sendNotch('entalhoModo', { aberta: notchAberto, visivel, invisivel: entalhoInvisivel(), estilo: entalhoEstilo(), emocao: emocaoMascote() });
}

function cancelarOcultar(): void {
  if (ocultarTimer) { clearTimeout(ocultarTimer); ocultarTimer = null; }
}

function atualizarVisibilidadeEntalho(): void {
  cancelarOcultar();
  const desativado = quitting || config.entalho === false || emTelaCheia;
  const deveMostrar = !desativado && (!entalhoInvisivel() || notchVisivel || notchAberto || notchOcupado());
  if (!deveMostrar) {
    if (notchWin && !notchWin.isDestroyed() && notchWin.isVisible()) {
      if (desativado) {
        notchWin.hide();
      } else {
        // anima recolhimento suave antes de esconder a janela
        enviarModoEntalho(false);
        ocultarTimer = setTimeout(() => {
          ocultarTimer = null;
          if (notchWin && !notchWin.isDestroyed() && !notchVisivel && !notchAberto && entalhoInvisivel() && !notchOcupado()) notchWin.hide();
        }, 260);
      }
    }
    return;
  }
  if (!notchWin || notchWin.isDestroyed()) {
    criarEntalho();
    return;
  }
  if (notchAberto) {
    posicionarEntalho(true);
    if (!notchWin.isVisible()) notchWin.showInactive();
    enviarModoEntalho(true);
  } else {
    if (!notchWin.isVisible()) {
      posicionarEntalho(false);
      notchWin.showInactive();
      enviarModoEntalho(true);
    } else {
      enviarModoEntalho(true);
      ocultarTimer = setTimeout(() => {
        ocultarTimer = null;
        if (!notchAberto) posicionarEntalho(false);
      }, 280);
    }
  }
}

function definirEntalhoAberto(v: boolean): void {
  if (v === notchAberto) return;
  notchAberto = v;
  if (v) notchVisivel = true;
  entrarDesde = 0;
  hoverCompactoDesde = 0;
  foraDesde = 0;
  atualizarVisibilidadeEntalho();
}

function iniciarSensorTopo(): void {
  if (sensorTopoTimer) return;
  sensorTopoTimer = setInterval(() => {
    if (quitting || config.entalho === false || emTelaCheia) return;
    const p = screen.getCursorScreenPoint();
    const b = screen.getPrimaryDisplay().bounds;
    const centroX = b.x + b.width / 2;
    const noTopo = p.y <= b.y + 6 && Math.abs(p.x - centroX) <= 150;

    if (!notchAberto) {
      const compactVisivel = !entalhoInvisivel() || notchVisivel || notchOcupado();
      if (!compactVisivel) {
        // Estágio 1: encostou no topo (120ms) -> mostra a pílula compacta (sem expandir ainda)
        if (noTopo) {
          if (!entrarDesde) entrarDesde = Date.now();
          else if (Date.now() - entrarDesde >= 120) {
            notchVisivel = true;
            entrarDesde = 0;
            hoverCompactoDesde = Date.now();
            foraDesde = 0;
            atualizarVisibilidadeEntalho();
          }
        } else {
          entrarDesde = 0;
        }
      } else {
        const rc = boundsEntalho(false);
        const sobreCompacto = p.x >= rc.x - 10 && p.x <= rc.x + rc.width + 10 && p.y >= rc.y && p.y <= rc.y + rc.height + 10;
        if (sobreCompacto || noTopo) {
          foraDesde = 0;
          // Estágio 2: segurou o mouse em cima por 650ms -> expande o painel completo
          if (!hoverCompactoDesde) hoverCompactoDesde = Date.now();
          else if (Date.now() - hoverCompactoDesde >= 650) definirEntalhoAberto(true);
        } else {
          hoverCompactoDesde = 0;
          if (notchVisivel) {
            if (!foraDesde) foraDesde = Date.now();
            else if (Date.now() - foraDesde >= 450) {
              notchVisivel = false;
              foraDesde = 0;
              atualizarVisibilidadeEntalho();
            }
          }
        }
      }
    } else {
      const r = boundsEntalho(true);
      const dentro = p.x >= r.x - 14 && p.x <= r.x + r.width + 14 && p.y >= r.y && p.y <= r.y + r.height + 14;
      if (dentro) {
        foraDesde = 0;
      } else {
        if (!foraDesde) foraDesde = Date.now();
        else if (Date.now() - foraDesde >= 450) {
          notchVisivel = false;
          definirEntalhoAberto(false);
        }
      }
    }
  }, 40);
}

function pararSensorTopo(): void {
  cancelarOcultar();
  if (sensorTopoTimer) { clearInterval(sensorTopoTimer); sensorTopoTimer = null; }
}

function bloquearDevTools(wc: Electron.WebContents): void {
  if (!app.isPackaged) return;
  wc.on('before-input-event', (e, input) => {
    const k = input.key.toLowerCase();
    if (k === 'f12' || ((input.control || input.meta) && input.shift && (k === 'i' || k === 'j' || k === 'c'))) {
      e.preventDefault();
    }
  });
}

function criarEntalho(): void {
  if (notchWin && !notchWin.isDestroyed()) return;
  const nw = new BrowserWindow({
    width: 112, height: 42,
    frame: false,
    transparent: true,
    icon: iconPath,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: !app.isPackaged },
  });
  notchWin = nw;
  nw.setAlwaysOnTop(true, 'screen-saver');
  nw.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  nw.loadFile(path.join(ROOT, 'renderer', 'entalho.html'));
  nw.webContents.on('will-navigate', (e) => e.preventDefault());
  bloquearDevTools(nw.webContents);
  nw.once('ready-to-show', () => atualizarVisibilidadeEntalho());
  nw.on('closed', () => { notchWin = null; });
}

const fsMonitor = new MonitorTelaCheia((fsAtivo) => {
  emTelaCheia = fsAtivo;
  if (fsAtivo) { notchAberto = false; notchVisivel = false; }
  atualizarVisibilidadeEntalho();
});

let envioEntalhoFila: Promise<unknown> = Promise.resolve();

function enviarPeloEntalho(origens: string[]): Promise<{ enviados: number; falhas: string[] }> {
  const exec = async (): Promise<{ enviados: number; falhas: string[] }> => {
    const e = eng();
    if (!e.mounter.letter) {
      if (e.state().status === 'conectado') {
        try { await doMount(); } catch {}
      }
    }
    const L = e.mounter.letter;
    if (!L) {
      notificar({ titulo: 'Unidade não montada', corpo: 'Conecte e monte o x-Disk antes de enviar arquivos pelo entalho.' });
      throw new Error('Monte a unidade primeiro.');
    }
    notchUploadCount++;
    atualizarVisibilidadeEntalho();
    try {
      const r = await copiarParaUnidade(origens, `${L}:\\`, (p: ProgressoEnvio) => sendNotch('entalhoUpload', p));
      if (r.enviados > 0) {
        notificar({
          titulo: r.enviados === 1 ? 'Arquivo enviado para o x-Disk' : `${r.enviados} itens enviados para o x-Disk`,
          corpo: `Salvo na unidade ${L}:. Clique para abrir no Explorador.`,
          aoClicar: () => { shell.openPath(`${L}:\\`); },
        });
      } else if (r.falhas.length) {
        notificar({ titulo: 'Erro no envio rápido', corpo: r.falhas[0]! });
      }
      return r;
    } finally {
      notchUploadCount = Math.max(0, notchUploadCount - 1);
      atualizarVisibilidadeEntalho();
    }
  };
  const next = envioEntalhoFila.then(exec, exec);
  envioEntalhoFila = next.catch(() => {});
  return next;
}

// ---------- Notificações nativas personalizadas do Windows (Toast XML com mascote x-Disk) ----------
const notifsAtivas = new Set<Notification>();
function notificar(opts: { titulo: string; corpo: string; silent?: boolean; aoClicar?: () => void; forcar?: boolean }): void {
  if (!opts.forcar && config.notificacoes === false) return;
  if (!Notification.isSupported()) {
    if (tray) tray.displayBalloon({ title: opts.titulo, content: opts.corpo, iconType: 'info' });
    return;
  }
  try {
    const n = process.platform === 'win32'
      ? new Notification({ toastXml: montarToastXml({ titulo: opts.titulo, corpo: opts.corpo, iconePath: iconPngPath, silent: opts.silent }) })
      : new Notification({ title: opts.titulo, body: opts.corpo, icon: iconPngPath, silent: opts.silent });
    notifsAtivas.add(n);
    n.on('click', () => (opts.aoClicar ? opts.aoClicar() : mostrar()));
    n.on('close', () => notifsAtivas.delete(n));
    n.show();
  } catch {
    if (tray) tray.displayBalloon({ title: opts.titulo, content: opts.corpo, iconType: 'info' });
  }
}

let prevLetra: string | null = null;
let prevSyncRodando = false;
let prevSemRede = false;
let syncInicioArquivos = 0;
let estadoInicializado = false;

function notificarMudancas(s: Estado): void {
  const curLetra = s.mounted ? s.mounted.letter : null;
  const curSync = !!s.sync.rodando;
  const curSemRede = !!s.semRede;
  if (!estadoInicializado) {
    estadoInicializado = true;
    prevLetra = curLetra;
    prevSyncRodando = curSync;
    prevSemRede = curSemRede;
    return;
  }
  if (!prevLetra && curLetra) {
    notificar({
      titulo: `Unidade ${curLetra}: montada`,
      corpo: 'Pronta no Explorador de Arquivos. Clique para abrir.',
      aoClicar: () => { shell.openPath(`${curLetra}:\\`); },
    });
  } else if (prevLetra && curLetra && prevLetra !== curLetra) {
    notificar({
      titulo: `Unidade movida para ${curLetra}:`,
      corpo: `x-Disk agora está acessível em ${curLetra}:. Clique para abrir.`,
      aoClicar: () => { shell.openPath(`${curLetra}:\\`); },
    });
  } else if (prevLetra && !curLetra && !quitting) {
    notificar({
      titulo: `Unidade ${prevLetra}: desmontada`,
      corpo: 'A unidade foi desconectada com segurança.',
      silent: true,
    });
  }
  if (!prevSyncRodando && curSync) syncInicioArquivos = s.stats.files;
  else if (prevSyncRodando && !curSync && s.status !== 'desconectado') {
    const novos = Math.max(0, s.stats.files - syncInicioArquivos);
    notificar({
      titulo: 'Sincronização concluída',
      corpo: novos > 0 ? `${novos} arquivo(s) importado(s) do Telegram.` : 'Seus arquivos estão atualizados.',
    });
  }
  if (!prevSemRede && curSemRede) {
    notificar({
      titulo: 'Conexão com o Telegram perdida',
      corpo: 'Reconectando automaticamente em segundo plano…',
      silent: true,
    });
  }
  prevLetra = curLetra;
  prevSyncRodando = curSync;
  prevSemRede = curSemRede;
}

function createWindow(): void {
  const w = new BrowserWindow({
    width: 1040, height: 700, minWidth: 760, minHeight: 540,
    backgroundColor: '#000000',
    title: 'x-Disk',
    icon: iconPath,
    frame: false,
    autoHideMenuBar: true,
    show: !process.argv.includes('--oculto'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: !app.isPackaged },
  });
  win = w;
  w.setIcon(iconPath);
  if (process.platform === 'win32') {
    w.setAppDetails({
      appId: APP_ID,
      appIconPath: app.isPackaged ? process.execPath : iconPath,
      appIconIndex: 0,
      relaunchCommand: app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${ROOT}"`,
      relaunchDisplayName: 'x-Disk',
    });
  }
  w.on('maximize', () => send('janelaMax', true));
  w.on('unmaximize', () => send('janelaMax', false));
  w.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  bloquearDevTools(w.webContents);
  const shot = process.env.XDISK_SHOT;
  if (shot && !app.isPackaged) { // teste: salva print da janela e fecha
    w.webContents.on('did-finish-load', () => setTimeout(async () => {
      fs.writeFileSync(shot, (await w.webContents.capturePage()).toPNG());
      quitting = true; app.exit(0);
    }, 2500));
  }
  w.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    w.hide();
    if (!config.trayHintShown) {
      notificar({ titulo: 'x-Disk em segundo plano', corpo: 'Continua rodando na bandeja. A unidade segue montada.', silent: true });
      config.trayHintShown = true; saveConfig(config);
    }
  });
}

function updateTray(state: Estado | null): void {
  if (!tray) return;
  const m = state && state.mounted;
  tray.setToolTip(m ? `x-Disk — unidade ${m.letter}: montada` : 'x-Disk');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir x-Disk', click: mostrar },
    { label: config.entalho === false ? 'Mostrar entalho no topo' : 'Ocultar entalho no topo', click: () => {
      config.entalho = config.entalho === false;
      saveConfig(config);
      atualizarVisibilidadeEntalho();
      updateTray(engine ? engine.state() : null);
    } },
    m ? { label: `Abrir unidade ${m.letter}:`, click: () => shell.openPath(`${m.letter}:\\`) } : { label: 'Montar unidade', enabled: !!state && state.status === 'conectado', click: () => { doMount().catch(() => {}); } },
    m ? { label: 'Desmontar', click: () => { eng().unmount().catch(() => {}); } } : { type: 'separator' },
    { type: 'separator' },
    { label: 'Sair', click: () => { quitApp(); } },
  ]));
}

// ---------- WinFsp (vem junto no app): sem ele a unidade fica limitada a arquivos de 50 MB ----------
let instalandoWinfsp: Promise<boolean> | null = null;
function instalarWinfsp(): Promise<boolean> {
  if (winfspInstalled()) return Promise.resolve(true);
  if (!fs.existsSync(winfspMsi)) return Promise.resolve(false);
  if (instalandoWinfsp) return instalandoWinfsp;
  instalandoWinfsp = hashConfere(winfspMsi).then((confere) => new Promise<number | null>((resolve) => {
    if (!confere) {
      // a pasta do app é gravável pelo usuário: um .msi trocado ganharia permissão de administrador
      eng().log('O instalador do WinFsp que veio com o app foi alterado; não vou executá-lo. Reinstale o x-Disk.');
      resolve(-2);
      return;
    }
    eng().log('Instalando o WinFsp (componente da unidade). Confirme a permissão do Windows...');
    const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'msiexec.exe'), ['/i', winfspMsi, '/passive', '/norestart'], { windowsHide: false });
    p.on('error', () => resolve(-1));
    p.on('exit', (code) => resolve(code));
  })).then((code) => {
    const ok = winfspInstalled();
    eng().log(ok ? 'WinFsp instalado: unidade sem limite de tamanho.' : `O WinFsp não foi instalado (código ${code}). A unidade vai funcionar no modo limitado.`);
    instalandoWinfsp = null;
    eng()._emit();
    return ok;
  });
  return instalandoWinfsp;
}

async function doMount(letter?: unknown): Promise<Estado> {
  const e = eng();
  if (e.mounter.letter) return e.state();
  // primeira montagem sem WinFsp: instala sozinho (uma vez; depois só pelo botão)
  if (!winfspInstalled() && !config.winfspPerguntado) {
    config.winfspPerguntado = true; saveConfig(config);
    await instalarWinfsp();
  }
  try { return await e.mount(letter); }
  catch (err) {
    e.log('Erro ao montar:', (err as Error).message);
    notificar({ titulo: 'Erro ao montar unidade', corpo: traduz(err) });
    throw err;
  }
}

async function quitApp(): Promise<void> {
  const busy = engine && engine.server && [...engine.server.active.values()].some((a) => a.type === 'enviando' || a.type === 'recebendo');
  if (busy && win) {
    const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Esperar', 'Sair mesmo assim'], defaultId: 0, cancelId: 0, title: 'Envio em andamento', message: 'Há arquivos sendo enviados ao Telegram. Se sair agora, eles serão reenviados na próxima vez que a unidade for montada.' });
    if (r.response === 0) return;
  }
  quitting = true;
  pararSensorTopo();
  fsMonitor.parar();
  if (notchWin && !notchWin.isDestroyed()) notchWin.destroy();
  try { if (engine) await engine.shutdown(); } catch {}
  try { await saveChain; } catch {}
  app.quit();
}

app.whenReady().then(async () => {
  config = await loadConfig();
  const e = new Engine({
    dataDir, rclonePath, config,
    saveConfig: (c) => { config = c; saveConfig(c); },
    log: (line) => { console.log(line); registrar(line); },
    onState: (s) => {
      send('estado', s);
      updateTray(s);
      notificarMudancas(s);
      const ocup = !!(s.activity.length || s.sync.rodando);
      if (ocup !== engineOcupado) { engineOcupado = ocup; atualizarVisibilidadeEntalho(); }
    },
  });
  engine = e;
  // depois de qualquer login (QR, telefone ou reconexão) monta a unidade sozinho
  e.onLoggedIn = () => { if (config.autoMount !== false) doMount().then(() => e.refreshLetters()).catch(() => {}); };
  createWindow();
  if (!process.env.XDISK_SHOT) {
    if (config.entalho !== false) criarEntalho();
    iniciarSensorTopo();
    fsMonitor.iniciar();
    screen.on('display-metrics-changed', () => posicionarEntalho(notchAberto));
  }
  tray = new Tray(iconeApp());
  tray.on('click', mostrar);
  updateTray(e.state());
  await e.mounter.limparOrfao().catch(() => {});
  e.refreshLetters();

  // reconecta sozinho e monta se estava configurado
  try {
    await e.resume();
  } catch (err) { e.log('Não reconectou:', (err as Error).message); }
  e.refreshLetters();
});

app.on('second-instance', mostrar);
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quitApp(); } });
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    quitting = true;
    pararSensorTopo();
    fsMonitor.parar();
    if (notchWin && !notchWin.isDestroyed()) notchWin.destroy();
    Promise.allSettled([engine ? engine.shutdown() : Promise.resolve(), saveChain]).finally(() => app.exit(0));
  });
}

// ---------- IPC (só invoke; o renderer não tem Node) ----------
type Resposta<T> = { ok: true; data: T } | { ok: false; error: string };
const wrap = <T>(fn: (...args: unknown[]) => T | Promise<T>) => async (_e: IpcMainInvokeEvent, ...args: unknown[]): Promise<Resposta<T>> => {
  try { return { ok: true, data: await fn(...args) }; }
  catch (e) { const m = traduz(e); if (engine) engine.log('Erro:', m); return { ok: false, error: m }; }
};
function traduz(e: unknown): string {
  const x = e as { errorMessage?: string; message?: string };
  const m = x?.errorMessage || x?.message || String(e);
  const map: Record<string, string> = {
    PHONE_NUMBER_INVALID: 'Número de telefone inválido. Digite com DDD, ex.: +55 00 00000-0000',
    PHONE_CODE_INVALID: 'Código incorreto.',
    PHONE_CODE_EXPIRED: 'Código expirou. Peça outro.',
    PASSWORD_HASH_INVALID: 'Senha de verificação em duas etapas incorreta.',
    API_ID_INVALID: 'Chave do app (api_id / api_hash) inválida. Confira em my.telegram.org.',
    FLOOD_WAIT: 'Muitas tentativas. Aguarde alguns minutos.',
    PHONE_NUMBER_BANNED: 'Esse número está banido pelo Telegram.',
  };
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k]!;
  return m;
}

// O que vem da tela é validado aqui (fronteira de confiança).
const texto = (v: unknown, max = 200): string => {
  if (typeof v !== 'string' || v.length > max) throw new Error('Dado inválido.');
  return v;
};
const objeto = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Dado inválido.');
  return v as Record<string, unknown>;
};

/** Conversa vinda da tela: só os tipos conhecidos, ids numéricos. */
const refConversa = (v: unknown): SyncChat['ref'] => {
  const r = objeto(v);
  const num = (x: unknown) => (x === undefined ? undefined : /^-?\d{1,20}$/.test(String(x)) ? String(x) : (() => { throw new Error('Dado inválido.'); })());
  if (r.type !== 'self' && r.type !== 'channel' && r.type !== 'chat' && r.type !== 'user') throw new Error('Dado inválido.');
  return { type: r.type, id: num(r.id), hash: num(r.hash) };
};

ipcMain.handle('estado', wrap(() => eng().state()));
ipcMain.handle('janMinimizar', wrap(() => { win?.minimize(); return true; }));
ipcMain.handle('janMaximizar', wrap(() => {
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
}));
ipcMain.handle('janFechar', wrap(() => { win?.close(); return true; }));
ipcMain.handle('salvarChaveApi', wrap((o) => {
  const { apiId, apiHash } = objeto(o);
  return eng().salvarChaveApi(texto(apiId, 20), texto(apiHash, 64));
}));
ipcMain.handle('enviarCodigo', wrap((phone) => eng().sendCode(texto(phone, 40))));
ipcMain.handle('entrar', wrap((code) => eng().signIn(texto(code, 20))));
ipcMain.handle('senha', wrap((pw) => eng().checkPassword(texto(pw, 256))));
ipcMain.handle('qrIniciar', wrap(() => { eng().startQr().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('qrCancelar', wrap(() => eng().cancelQr()));
ipcMain.handle('cancelarLogin', wrap(() => eng().cancelarLogin()));
ipcMain.handle('pararReconexao', wrap(() => eng().pararReconexao()));
ipcMain.handle('limparPrevias', wrap(() => eng().limparPrevias()));
ipcMain.handle('montar', wrap((letter) => doMount(letter === undefined || letter === null || letter === '' ? undefined : texto(letter, 1))));
ipcMain.handle('trocarLetra', wrap((letter) => eng().trocarLetra(texto(letter, 1))));
ipcMain.handle('desmontar', wrap(() => eng().unmount()));
ipcMain.handle('instalarWinfsp', wrap(async () => {
  const ok = await instalarWinfsp();
  if (!ok) throw new Error('O WinFsp não foi instalado. Tente de novo e clique em "Sim" quando o Windows pedir permissão.');
  // estava no modo limitado: remonta no modo completo
  const e = eng();
  if (e.mounter.letter && e.mounter.mode !== 'rclone') { const L = e.mounter.letter; await e.unmount(); await doMount(L); }
  return true;
}));
ipcMain.handle('abrirUnidade', wrap(() => { const L = eng().mounter.letter; if (L) shell.openPath(`${L}:\\`); }));
ipcMain.handle('letras', wrap(() => eng().refreshLetters()));
ipcMain.handle('backup', wrap(() => eng().backupNow()));
ipcMain.handle('conversas', wrap(() => eng().listarConversas()));
ipcMain.handle('salvarSync', wrap((o) => {
  const { conversas, auto } = objeto(o);
  if (conversas !== undefined && !Array.isArray(conversas)) throw new Error('Dado inválido.');
  return eng().salvarSync({
    conversas: (conversas as unknown[] | undefined)?.map((c) => {
      const x = objeto(c);
      const key = texto(x.key);
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new Error('Dado inválido.');
      return { key, title: texto(x.title, 300), kind: texto(x.kind, 20), ref: refConversa(x.ref), on: !!x.on };
    }),
    auto: auto === undefined ? undefined : !!auto,
  });
}));
ipcMain.handle('sincronizar', wrap(() => { eng().sincronizar().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('buscarMudancas', wrap(() => eng().buscarMudancas()));
ipcMain.handle('versoesIndice', wrap(() => eng().versoesIndice()));
ipcMain.handle('restaurarIndice', wrap((id) => eng().restaurarIndice(id)));
ipcMain.handle('esvaziarLixeira', wrap(() => eng().esvaziarLixeira()));
ipcMain.handle('reativarPasta', wrap((k) => eng().reativarPasta(texto(k, 300))));
ipcMain.handle('sair', wrap(async () => { await eng().logout(); }));
ipcMain.handle('abrirLink', wrap((which) => {
  const links: Record<string, string> = { winfsp: 'https://github.com/winfsp/winfsp', mytg: 'https://my.telegram.org' };
  const url = links[String(which)];
  if (url) return shell.openExternal(url);
}));
ipcMain.handle('abrirDados', wrap(() => shell.openPath(dataDir)));
ipcMain.handle('opcoes', wrap(() => ({
  autoMount: config.autoMount !== false,
  autoStart: app.getLoginItemSettings().openAtLogin,
  notificacoes: config.notificacoes !== false,
  entalho: config.entalho !== false,
  entalhoEstilo: entalhoEstilo(),
  emocaoMascote: emocaoMascote(),
  cacheSizeGB: config.cacheSizeGB || 10,
  miniaturas: config.miniaturas !== false,
  portable: !!portableDir,
})));
ipcMain.handle('salvarOpcoes', wrap((v) => {
  const o = objeto(v);
  const e = eng();
  if ('autoMount' in o) config.autoMount = !!o.autoMount;
  if ('notificacoes' in o) config.notificacoes = !!o.notificacoes;
  if ('entalhoEstilo' in o && (o.entalhoEstilo === 'entalho' || o.entalhoEstilo === 'ilha')) {
    config.entalhoEstilo = o.entalhoEstilo;
    posicionarEntalho(notchAberto);
    enviarModoEntalho(!entalhoInvisivel() || notchVisivel || notchAberto || notchOcupado());
  }
  if ('emocaoMascote' in o && typeof o.emocaoMascote === 'string' && EMOCOES_VALIDAS.has(o.emocaoMascote)) {
    config.emocaoMascote = o.emocaoMascote;
    enviarModoEntalho(!entalhoInvisivel() || notchVisivel || notchAberto || notchOcupado());
  }
  if ('entalho' in o) { config.entalho = !!o.entalho; atualizarVisibilidadeEntalho(); updateTray(e.state()); }
  if ('cacheSizeGB' in o) e.setCacheSize(o.cacheSizeGB);
  if ('miniaturas' in o) e.setMiniaturas(o.miniaturas);
  if ('autoStart' in o) app.setLoginItemSettings({ openAtLogin: !!o.autoStart, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--oculto'] });
  saveConfig(config);
  return true;
}));
ipcMain.handle('entalhoExpandir', wrap((aberto) => {
  definirEntalhoAberto(!!aberto);
  return true;
}));
ipcMain.handle('entalhoAlternarInvisivel', wrap(() => {
  config.entalhoInvisivel = !entalhoInvisivel();
  saveConfig(config);
  atualizarVisibilidadeEntalho();
  return entalhoInvisivel();
}));
ipcMain.handle('entalhoAbrirApp', wrap(() => {
  notchVisivel = false;
  definirEntalhoAberto(false);
  mostrar();
  return true;
}));
ipcMain.handle('entalhoEnviar', wrap((lista) => {
  if (!Array.isArray(lista) || lista.length > 200) throw new Error('Lista de arquivos inválida.');
  const caminhos = lista.map((x) => texto(x, 1024));
  return enviarPeloEntalho(caminhos);
}));
ipcMain.handle('entalhoEscolher', wrap(async () => {
  const opts: Electron.OpenDialogOptions = {
    title: 'Enviar arquivos para o x-Disk',
    properties: ['openFile', 'multiSelections'],
  };
  const r = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (r.canceled || !r.filePaths.length) return { enviados: 0, falhas: [] };
  return enviarPeloEntalho(r.filePaths);
}));
ipcMain.handle('testarNotificacao', wrap(() => {
  const L = eng().mounter.letter;
  notificar({
    titulo: L ? `x-Disk ativo na unidade ${L}:` : 'Notificações do x-Disk ativadas',
    corpo: L ? 'Clique aqui para abrir sua unidade no Explorador de Arquivos.' : 'Você receberá avisos quando a unidade montar, sincronizar ou desconectar.',
    aoClicar: L ? () => { shell.openPath(`${L}:\\`); } : mostrar,
    forcar: true,
  });
  return true;
}));
