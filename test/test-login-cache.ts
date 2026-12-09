// Login salvo (reconexão sem internet / sessão encerrada) e cache de carregamento (prévias).
import assert from 'assert';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { Engine } from '../src/engine';
import { TelegramStorage } from '../src/telegram';
import { Previas } from '../src/previas';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdlogin-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // ---------- login salvo ----------
  const salvo = { session: 'SESSAO-SALVA', apiId: '1', apiHash: 'a'.repeat(32) };
  let gravado = null;
  const e = new Engine({ dataDir: path.join(tmp, 'd1'), rclonePath: 'x', config: { ...salvo }, saveConfig: (c) => { gravado = { ...c }; } });
  assert.strictEqual(e.state().status, 'reconectando', 'abre já reconectando (não mostra QR)');
  let falhas = 2, entrou = false;
  e._newClient = function () { this.tg = { connect: async () => { if (falhas-- > 0) throw new Error('sem internet'); }, sessaoValida: async () => true, disconnect: () => {} }; };
  e._afterLogin = async function () { entrou = true; this.status = 'conectado'; };
  const qr = e.startQr(); // a tela tenta gerar QR enquanto reconecta: tem que ser ignorado
  assert.strictEqual(await qr, undefined);
  const t0 = Date.now();
  assert.strictEqual(await e.resume(), true);
  assert.ok(entrou && e.status === 'conectado');
  assert.ok(Date.now() - t0 > 10000, 'tentou de novo depois de falhar');
  assert.strictEqual(e.config.session, 'SESSAO-SALVA', 'login continua salvo');
  console.log('OK: sem internet ao ligar, reconecta sozinho com o login salvo');

  const e2 = new Engine({ dataDir: path.join(tmp, 'd2'), rclonePath: 'x', config: { ...salvo }, saveConfig: (c) => { gravado = { ...c }; } });
  e2._newClient = function () { this.tg = { connect: async () => {}, sessaoValida: async () => false, disconnect: () => {} }; };
  assert.strictEqual(await e2.resume(), false);
  assert.strictEqual(e2.status, 'desconectado');
  assert.strictEqual(gravado.session, '', 'sessão encerrada no Telegram: pede login de novo');
  console.log('OK: sessão encerrada pelo Telegram pede login de novo');

  const e3 = new Engine({ dataDir: path.join(tmp, 'd3'), rclonePath: 'x', config: { ...salvo } });
  e3._newClient = function () { this.tg = { connect: async () => { throw new Error('sem internet'); }, disconnect: () => {} }; };
  const pr = e3.resume();
  await sleep(300);
  e3.pararReconexao();
  assert.strictEqual(await pr, false);
  assert.strictEqual(e3.status, 'desconectado', '"Entrar com outra conta" funciona');
  console.log('OK: dá para trocar de conta enquanto reconecta');

  // ---------- cache de carregamento ----------
  const dir = path.join(tmp, 'previas');
  const mk = () => new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '', cacheDir: dir });
  const MB = 1024 * 1024;
  let baixados = [];
  const falso = (tg) => { tg._getChunk = async (part, o) => { baixados.push(o); return Buffer.alloc(Math.min(MB, part.size - o), o / MB + 1); }; tg._aquecerMensagens = async () => {}; return tg; };
  const video = { path: '/v/filme.mp4', parts: [{ msgId: 5, size: 5 * MB + 10, chat: { type: 'channel', id: '9', hash: '1' } }] };
  const ler = async (tg, pt, s, e) => { const out = []; for await (const b of tg.readRange(pt, s, e)) out.push(b); return Buffer.concat(out); };

  const tg1 = falso(mk());
  tg1.preaquecer([video, { path: '/v/a.txt', parts: [{ msgId: 6, size: 100 }] }]);
  for (let i = 0; i < 50 && (tg1._trabalhando || tg1._filaPrev.length); i++) await sleep(20);
  await sleep(100);
  assert.deepStrictEqual(baixados.sort((a, b) => a - b), [0, 5 * MB], 'abrir a pasta baixa começo e fim do vídeo (txt não)');

  const tg2 = falso(mk()); // depois de reiniciar o app
  baixados = [];
  const inicio = await ler(tg2, video.parts[0], 0, 1000);
  assert.strictEqual(inicio.length, 1001);
  assert.strictEqual(inicio[0], 1);
  const fim = await ler(tg2, video.parts[0], 5 * MB, 5 * MB + 9);
  assert.strictEqual(fim.length, 10);
  assert.deepStrictEqual(baixados, [], 'começo e fim vieram do cache em disco, sem baixar');
  await ler(tg2, video.parts[0], 2 * MB, 2 * MB + 5);
  assert.deepStrictEqual(baixados, [2 * MB], 'o meio do arquivo é baixado normalmente');
  assert.ok(tg2.previas.info().arquivos >= 2);
  await tg2.previas.limpar();
  assert.strictEqual(tg2.previas.info().arquivos, 0);
  console.log('OK: cache de carregamento (prévias) em disco');

  // ---------- logout limpa caches locais e estado da conta ----------
  const dOut = path.join(tmp, 'dout');
  const eOut = new Engine({ dataDir: dOut, rclonePath: 'x', config: { session: 'S', apiId: '1', apiHash: 'a'.repeat(32), channel: { id: '9', hash: '8', title: 'X' }, lastBackupMsgId: 42 } });
  eOut.index.putFile('/segredo.txt', { size: 10, parts: [{ msgId: 1, size: 10 }] });
  eOut.index.saveNow();
  fs.writeFileSync(path.join(dOut, 'indice-base.json'), '{}');
  fs.mkdirSync(path.join(dOut, 'previas'), { recursive: true });
  fs.writeFileSync(path.join(dOut, 'previas', 'a.bin'), '123');
  fs.mkdirSync(path.join(dOut, 'cache', 'vfs'), { recursive: true });
  fs.writeFileSync(path.join(dOut, 'cache', 'vfs', 'doc.pdf'), '456');
  fs.mkdirSync(path.join(dOut, 'temp'), { recursive: true });
  fs.writeFileSync(path.join(dOut, 'temp', 'tmp.part'), '789');
  eOut.miniaturas.feitos.set('/segredo.txt|1|10', Date.now());
  fs.writeFileSync(path.join(dOut, 'miniaturas.json'), '{"x":1}');
  eOut.pastas.pendentes.add('/PastaPendente');
  eOut.tg = { connect: async () => {}, logout: async () => {}, disconnect: async () => {}, previas: { limpar: async () => {} } } as any;
  eOut.user = { id: '1', name: 'Teste', username: 't', phone: '123' };
  // arquivo gravado na unidade e ainda não enviado pelo rclone: o logout recusa e não apaga nada
  const meta = path.join(dOut, 'cache', 'vfsMeta', 'webdav{x}', 'novo.txt');
  fs.mkdirSync(path.dirname(meta), { recursive: true });
  fs.writeFileSync(meta, '{\n\t"Size": 3,\n\t"Dirty": true\n}');
  await assert.rejects(eOut.logout(), /1 arquivo\(s\) para enviar/);
  assert.ok(fs.existsSync(path.join(dOut, 'cache', 'vfs', 'doc.pdf')), 'cache preservado com envio pendente');
  assert.strictEqual(eOut.config.session, 'S');
  fs.writeFileSync(meta, '{\n\t"Size": 3,\n\t"Dirty": false\n}');
  await eOut.logout();
  assert.strictEqual(eOut.tg, null);
  assert.strictEqual(eOut.user, null);
  assert.strictEqual(eOut.status, 'desconectado');
  assert.strictEqual(eOut.index.rev, 0);
  assert.strictEqual(eOut.config.session, '');
  assert.strictEqual(eOut.config.channel, null);
  assert.strictEqual(eOut.pastas.pendentes.size, 0);
  assert.strictEqual(eOut.miniaturas.feitos.size, 0);
  for (const rel of ['indice.json', 'indice-base.json', 'previas', 'cache', 'temp', 'miniaturas.json']) {
    assert.ok(!fs.existsSync(path.join(dOut, rel)), `${rel} deveria ter sido removido no logout`);
  }
  console.log('OK: logout limpa caches locais e estado da conta');

  // ---------- gravação concorrente em Previas ----------
  const pConc = new Previas(path.join(tmp, 'prev-conc'));
  const bufConc = Buffer.alloc(1024, 7);
  await Promise.all([pConc.gravar('k', 0, bufConc), pConc.gravar('k', 0, bufConc), pConc.gravar('k', 0, bufConc)]);
  assert.strictEqual(pConc.info().arquivos, 1);
  assert.strictEqual(pConc.info().bytes, bufConc.length);
  console.log('OK: gravação concorrente em Previas sem duplicar');

  // ---------- backupNow + shutdown concorrentes ----------
  const dBk = path.join(tmp, 'dbk');
  const eBk = new Engine({ dataDir: dBk, rclonePath: 'x', config: { session: 'S', apiId: '1', apiHash: 'a'.repeat(32) } });
  let liberaBk1: (() => void) | null = null;
  let backupsEnviados: number[] = [];
  eBk.tg = {
    peer: {},
    findLatestIndex: async () => null,
    backupIndex: async (json: any) => {
      if (backupsEnviados.length === 0) await new Promise<void>((r) => { liberaBk1 = r; });
      backupsEnviados.push(json.rev);
      return backupsEnviados.length;
    },
    podarIndices: async () => {},
  } as any;
  eBk.index.putFile('/um.txt', { size: 1, parts: [{ msgId: 1, size: 1 }] });
  const bk1 = eBk.backupNow();
  while (!liberaBk1) await sleep(10);
  eBk.index.putFile('/dois.txt', { size: 2, parts: [{ msgId: 2, size: 2 }] });
  const sd = eBk.shutdown();
  liberaBk1();
  await Promise.all([bk1, sd]);
  assert.deepStrictEqual(backupsEnviados, [1, 2], 'shutdown deve esperar backup atual e enviar mudança pendente');
  console.log('OK: backupNow + shutdown concorrentes preservam última revisão');

  // ---------- restaurar versão antiga do índice ----------
  const eRs = new Engine({ dataDir: path.join(tmp, 'drs'), rclonePath: 'x', config: { session: 'S', apiId: '1', apiHash: 'a'.repeat(32) } });
  eRs.tg = { baixarIndice: async (id: number) => ({ rev: 3, nodes: [{ path: '/antigo.txt', type: 'file', size: 1, parts: [{ msgId: id, size: 1 }], mtime: 1, ctime: 1 }] }) } as any;
  for (let i = 0; i < 8; i++) eRs.index.putFile(`/novo${i}.txt`, { size: 1, parts: [{ msgId: 100 + i, size: 1 }] });
  const revAntes = eRs.index.rev;
  await eRs.restaurarIndice(5);
  assert.ok(eRs.index.get('/antigo.txt') && !eRs.index.get('/novo0.txt'), 'volta ao conteúdo da versão escolhida');
  assert.ok(eRs.index.rev > revAntes, 'revisão sobe para os outros PCs aceitarem a restauração');
  assert.throws(() => eRs.restaurarIndice('x'), /Versão inválida/);
  console.log('OK: restaurar versão do índice');

  // ---------- salvarSync, onUnexpectedExit, cancelarLogin e truncamento de _naFila ----------
  const eSec = new Engine({ dataDir: path.join(tmp, 'dsec'), rclonePath: 'x', config: { session: 'S', apiId: '1', apiHash: 'a'.repeat(32) } });
  eSec.salvarSync({
    conversas: [{ key: '__proto__', title: 'x', kind: 'grupo', ref: { type: 'self' }, on: true }],
  });
  assert.strictEqual(({} as any).on, undefined, 'salvarSync não pode poluir Object.prototype');
  eSec.status = 'montado';
  eSec.mounter.onUnexpectedExit!(1);
  assert.strictEqual(eSec.status, 'conectado', 'onUnexpectedExit volta status de montado para conectado');
  eSec.status = 'aguardando-codigo';
  eSec.tg = { disconnect: () => {} } as any;
  eSec.cancelarLogin();
  assert.strictEqual(eSec.status, 'desconectado', 'cancelarLogin volta para desconectado');
  assert.strictEqual(eSec.tg, null);

  const tgFila = mk();
  tgFila._aquecerMensagens = async () => {};
  tgFila._rodarFila = () => {};
  const arqsLote1 = Array.from({ length: 300 }, (_, i) => ({ path: `/a/${i}.jpg`, type: 'file' as const, size: 10, mtime: 1, ctime: 1, parts: [{ msgId: i + 1, size: 10 }] }));
  const arqsLote2 = Array.from({ length: 300 }, (_, i) => ({ path: `/b/${i}.jpg`, type: 'file' as const, size: 10, mtime: 1, ctime: 1, parts: [{ msgId: 1000 + i, size: 10 }] }));
  const arqsLote3 = Array.from({ length: 100 }, (_, i) => ({ path: `/c/${i}.jpg`, type: 'file' as const, size: 10, mtime: 1, ctime: 1, parts: [{ msgId: 2000 + i, size: 10 }] }));
  tgFila.preaquecer(arqsLote1);
  tgFila.preaquecer(arqsLote2);
  tgFila.preaquecer(arqsLote3);
  assert.strictEqual(tgFila._filaPrev.length, 600);
  assert.strictEqual(tgFila._naFila.size, 600, 'itens truncados além de 600 devem sair de _naFila');
  console.log('OK: salvarSync seguro, status em queda/cancelamento e limpeza de _naFila');

  // ---------- salvarChaveApi pela tela de login ----------
  const dKey = path.join(tmp, 'dkey');
  const eKey = new Engine({ dataDir: dKey, rclonePath: 'x', config: {} });
  if (!eKey.state().hasApi) {
    assert.throws(() => eKey.salvarChaveApi('abc', '123'), /api_id/i, 'chave inválida deve ser rejeitada');
    const stKey = eKey.salvarChaveApi(' 123456 ', 'a'.repeat(32));
    assert.strictEqual(stKey.hasApi, true);
    assert.strictEqual(eKey.config.apiId, '123456');
    assert.strictEqual(eKey.config.apiHash, 'a'.repeat(32));
    console.log('OK: salvarChaveApi valida e persiste chave na tela');
  }

  // ---------- trocarLetra (desmontado e validação) ----------
  const eLet = new Engine({ dataDir: path.join(tmp, 'dlet'), rclonePath: 'x', config: {} });
  await assert.rejects(() => eLet.trocarLetra('C'), /inválida/i, 'letra C deve ser rejeitada');
  await eLet.trocarLetra('x');
  assert.strictEqual(eLet.config.letter, 'X', 'trocarLetra desmontado salva a preferência');
  const eAuto = new Engine({ dataDir: path.join(tmp, 'dauto'), rclonePath: 'x', config: {} });
  let montadaAuto = '';
  eAuto.server = { port: 12345, active: new Map() } as any;
  eAuto.mounter.mount = async (o: any) => { montadaAuto = o.letter; eAuto.mounter.letter = o.letter; return { mode: 'rclone', letter: o.letter }; };
  await eAuto.mount();
  assert.ok(/^[D-Z]$/.test(montadaAuto), 'mount automático escolhe letra livre');
  assert.strictEqual(eAuto.config.letter, undefined, 'mount automático não fixa T nem sobrescreve preferência');
  console.log('OK: trocarLetra valida/salva e mount automático escolhe 1ª letra livre');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('TUDO OK');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
