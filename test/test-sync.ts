// Testa a sincronização sem Telegram: importação organizada por pastas, não duplicar,
// não apagar mensagens de outras conversas e a mesclagem do índice entre 2 computadores.
import assert from 'assert';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { IndexStore } from '../src/index-store';
import { montarToastXml } from '../src/notificar';
import { copiarParaUnidade } from '../src/entalho';
import { importarConversas, mesclarIndices, categoria, nomeSeguro } from '../src/sync';
import { DriveServer } from '../src/webdav';
import type { FileNode, SyncChat } from '../src/types';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdsync-'));

// mensagens falsas da conversa "Mensagens Salvas"
const msgs = [
  { id: 10, date: 1700000000, info: { name: 'foto_1.jpg', size: 1000, mime: 'image/jpeg', thumb: 'y' } },
  { id: 11, date: 1700000100, info: { name: 'App Legal.apk', size: 5000, mime: 'application/vnd.android.package-archive' } },
  { id: 12, date: 1700000200, info: { name: 'contrato.pdf', size: 300, mime: 'application/pdf' } },
  { id: 13, date: 1700000300, info: null }, // figurinha
  { id: 14, date: 1700000400, info: { name: 'contrato.pdf', size: 301, mime: 'application/pdf' } }, // mesmo nome
  { id: 15, date: 1700000500, info: { name: 'filme:parte 1?.mkv', size: 9000, mime: 'video/x-matroska' } },
];
const tg = {
  async *varrerMidia(ref, minId) { for (const m of msgs) if (m.id > minId) yield { msg: { id: m.id, date: m.date }, info: m.info }; },
};

(async () => {
  // categorias
  assert.strictEqual(categoria('a.EXE'), 'Programas');
  assert.strictEqual(categoria('x', 'video/mp4'), 'Vídeos');
  assert.strictEqual(categoria('x.rar'), 'Compactados');
  assert.strictEqual(categoria('x.qqq'), 'Outros');
  assert.strictEqual(nomeSeguro('a:b?c.'), 'a_b_c');

  // mover/copiar pasta por cima da pasta-mãe não pode apagar a origem (nem suas mensagens)
  const ix = new IndexStore(path.join(tmp, 'mae.json'));
  ix.mkdir('/a'); ix.mkdir('/a/b'); ix.putFile('/a/b/f.txt', { size: 1, parts: [{ msgId: 7, size: 1 }] });
  assert.throws(() => ix.move('/a/b', '/a', true), /contém a origem/);
  assert.throws(() => ix.copy('/a/b', '/a', true), /si mesmo/);
  assert.throws(() => ix.move('/a/b/f.txt', '/a', true), /contém a origem/);
  assert.ok(ix.get('/a/b/f.txt'), 'origem continua no índice');
  ix.move('/a/b', '/b'); // mover normal continua funcionando
  assert.ok(ix.get('/b/f.txt'));

  // lixeira: apagar pasta guarda a estrutura; expira só o que é velho; esvaziar devolve as partes
  ix.putFile('/b/g.txt', { size: 1, parts: [{ msgId: 8, size: 1 }] });
  ix.paraLixeira('/b/f.txt', 1000); // apagado "há muito tempo"
  ix.putFile('/b/f.txt', { size: 1, parts: [{ msgId: 9, size: 1 }] }); // nome repetido na lixeira vira (conflito)
  ix.paraLixeira('/b', 5000);
  assert.ok(!ix.get('/b'));
  assert.ok(ix.get('/Lixeira/b/f.txt') && ix.get('/Lixeira/b/g.txt') && ix.get('/Lixeira/b/f (conflito).txt'));
  assert.throws(() => ix.paraLixeira('/'), /raiz/);
  let r = ix.esvaziarLixeira(2000);
  assert.deepStrictEqual(r.partes.map((x) => x.msgId), [7], 'só o que passou do prazo');
  r = ix.esvaziarLixeira();
  assert.deepStrictEqual(r.partes.map((x) => x.msgId).sort(), [8, 9]);
  assert.deepStrictEqual(ix.list('/Lixeira'), [], 'pastas vazias saem junto');

  const index = new IndexStore(path.join(tmp, 'i.json'));
  const chat: SyncChat = { key: 'self', title: 'Mensagens Salvas', kind: 'salvas', ref: { type: 'self' }, on: true };
  index.meta.sync = { chats: { self: chat } };
  const n1 = await importarConversas(tg, index, [chat]);
  assert.strictEqual(n1, 5, 'deveria importar 5 arquivos');
  const raiz = '/Telegram/Mensagens Salvas';
  assert.ok(index.get(raiz + '/Fotos/foto_1.jpg'));
  assert.ok(index.get(raiz + '/Programas/App Legal.apk'));
  assert.ok(index.get(raiz + '/Documentos/contrato.pdf'));
  assert.ok(index.get(raiz + '/Documentos/contrato (2).pdf'), 'nome repetido vira (2)');
  assert.ok(index.get(raiz + '/Vídeos/filme_parte 1_.mkv'), 'nome inválido no Windows corrigido');
  assert.strictEqual(chat.lastId, 15);
  const foto = index.get(raiz + '/Fotos/foto_1.jpg') as FileNode;
  assert.deepStrictEqual(foto.parts[0], { msgId: 10, size: 1000, chat: { type: 'self' }, thumb: 'y' });
  assert.strictEqual(foto.mtime, 1700000000 * 1000, 'data do arquivo = data da mensagem');
  console.log('OK: importa e organiza por pastas');

  // de novo: nada duplicado; mesmo apagando lastId (varre tudo), reconhece o que já veio
  chat.lastId = 0;
  index.move(raiz + '/Programas/App Legal.apk', '/App renomeado.apk');
  const n2 = await importarConversas(tg, index, [chat]);
  assert.strictEqual(n2, 0, 'não pode duplicar (nem o que foi movido/renomeado)');
  msgs.push({ id: 20, date: 1700001000, info: { name: 'novo.zip', size: 10, mime: 'application/zip' } });
  const n3 = await importarConversas(tg, index, [chat]);
  assert.strictEqual(n3, 1);
  assert.ok(index.get(raiz + '/Compactados/novo.zip'));
  console.log('OK: sincronização incremental sem duplicar');

  // apagar arquivo importado NÃO apaga mensagem da conversa original; do canal sim
  const apagadas = [];
  const srv = new DriveServer({ index, storage: { deleteMessages: async (ids) => { apagadas.push(...ids); } } as any, tmpDir: tmp, token: 'x', log: () => {} });
  index.putFile('/meu.txt', { size: 3, parts: [{ msgId: 999, size: 3 }] });
  await srv._deleteOrphans(index.remove(raiz + '/Fotos/foto_1.jpg'));
  await srv._deleteOrphans(index.remove('/meu.txt'));
  assert.deepStrictEqual(apagadas, [999], 'só a mensagem do canal do x-Disk pode ser apagada');
  console.log('OK: apagar na unidade não apaga a mensagem original');

  // mesclagem entre 2 computadores
  const mk = (nodes, meta?): any => ({ rev: 1, nodes: [{ path: '/', type: 'dir' }, ...nodes], meta: meta || {} });
  const f = (p, id, mtime = 1) => ({ path: p, type: 'file', size: 1, parts: [{ msgId: id, size: 1 }], mtime });
  const base = mk([f('/a.txt', 1), f('/b.txt', 2), f('/c.txt', 3), { path: '/P', type: 'dir' }]);
  const local = mk([f('/a.txt', 1), f('/c.txt', 33, 5), { path: '/P', type: 'dir' }, f('/P/local.txt', 4)]); // apagou b, mudou c
  const remoto = mk([f('/a.txt', 1), f('/b.txt', 2), f('/c.txt', 3), f('/remoto.txt', 5)], { sync: { chats: { self: { on: true, lastId: 50, at: 2 } } } }); // apagou P, criou remoto
  const { json, igualAoRemoto } = mesclarIndices(base, local, remoto);
  const paths = json.nodes.map((n) => n.path).sort();
  assert.deepStrictEqual(paths, ['/P/local.txt', '/a.txt', '/c.txt', '/remoto.txt']);
  assert.strictEqual((json.nodes.find((n) => n.path === '/c.txt') as FileNode).parts[0].msgId, 33, 'mudança local mantida');
  assert.strictEqual(json.meta.sync.chats.self.lastId, 50);
  assert.strictEqual(igualAoRemoto, false);
  const idx2 = new IndexStore(path.join(tmp, 'j.json'));
  idx2.fromJSON(json);
  assert.ok(idx2.get('/P/local.txt'), 'pasta recriada para o arquivo novo');
  const r2 = mesclarIndices(remoto, remoto, remoto);
  assert.strictEqual(r2.igualAoRemoto, true);
  console.log('OK: mesclagem entre computadores');

  // cancelar no meio da varredura decrescente (como GramJS) não pode avançar lastId
  const desc = [100, 99, 98, 97].map((id) => ({ id, date: 1700000000 + id, info: { name: `arq_${id}.jpg`, size: 50, mime: 'image/jpeg' } }));
  const tgDesc = {
    async *varrerMidia(_ref, minId) { for (const m of desc) if (m.id > minId) yield { msg: { id: m.id, date: m.date }, info: m.info }; },
  };
  const idxCancel = new IndexStore(path.join(tmp, 'cancel.json'));
  const chatCancel: SyncChat = { key: 'c55', title: 'Grupo Teste', kind: 'grupo', ref: { type: 'channel', id: '55', hash: '1' }, on: true };
  const nCanc = await importarConversas(tgDesc, idxCancel, [chatCancel], { cancelado: () => idxCancel.stats().files >= 1 });
  assert.strictEqual(nCanc, 1);
  assert.strictEqual(chatCancel.lastId || 0, 0, 'cancelar não pode pular histórico antigo');
  const nRetomado = await importarConversas(tgDesc, idxCancel, [chatCancel]);
  assert.strictEqual(nRetomado, 3, 'retomada importa os 3 restantes sem duplicar o 1º');
  assert.strictEqual(chatCancel.lastId, 100, 'só atualiza lastId ao concluir sem cancelamento');
  console.log('OK: cancelar sincronização preserva histórico antigo');

  // saveNow() com EPERM no renameSync usa fallback sem derrubar, e timer de changed() reporta onError
  const idxErr = new IndexStore(path.join(tmp, 'perm.json'));
  idxErr.putFile('/teste.txt', { size: 1, parts: [{ msgId: 1, size: 1 }] });
  const origRename = fs.renameSync;
  try {
    (fs as any).renameSync = () => { throw Object.assign(new Error('travado'), { code: 'EPERM' }); };
    idxErr.saveNow();
  } finally {
    (fs as any).renameSync = origRename;
  }
  assert.ok(fs.existsSync(path.join(tmp, 'perm.json')), 'fallback gravou perm.json mesmo com EPERM');
  assert.ok(!fs.existsSync(path.join(tmp, 'perm.json.tmp')), 'arquivo .tmp foi removido após fallback');

  const idxTimer = new IndexStore(path.join(tmp, 'timer.json'));
  let erroTimer: unknown = null;
  idxTimer.onError = (e) => { erroTimer = e; };
  idxTimer.saveNow = () => { throw new Error('falha simulada no timer'); };
  idxTimer.changed();
  await new Promise((r) => setTimeout(r, 650));
  assert.ok(erroTimer instanceof Error && erroTimer.message === 'falha simulada no timer', 'erro no timer foi capturado por onError');
  idxTimer.saveNow = IndexStore.prototype.saveNow;
  idxTimer.saveNow(); // cancela retries pendentes antes de remover tmp
  console.log('OK: saveNow resiliente a EPERM e timer sem uncaughtException');

  // conflito arquivo vs pasta no merge e em IndexStore.fromJSON
  const mLocal = mk([f('/Docs', 10, 5)]);
  const mRemoto = mk([{ path: '/Docs', type: 'dir' }, f('/Docs/manual.pdf', 11, 6)]);
  const mRes = mesclarIndices(mk([]), mLocal, mRemoto);
  const idxMerge = new IndexStore(path.join(tmp, 'merge-conflito.json'));
  idxMerge.fromJSON(mRes.json);
  assert.strictEqual(idxMerge.get('/Docs')?.type, 'dir');
  assert.ok(idxMerge.get('/Docs/manual.pdf'), 'filho da pasta preservado após merge');
  assert.ok(idxMerge.get('/Docs (conflito)'), 'arquivo conflitante preservado como irmão');

  const idxDireto = new IndexStore(path.join(tmp, 'direto-conflito.json'));
  idxDireto.fromJSON(mk([f('/A', 20, 1), f('/A/b.txt', 21, 2)]));
  assert.strictEqual(idxDireto.get('/A')?.type, 'dir');
  assert.ok(idxDireto.get('/A/b.txt'), 'filho preservado em fromJSON direto');
  assert.ok(idxDireto.get('/A (conflito)'), 'arquivo conflitante desviado em fromJSON direto');
  console.log('OK: conflito arquivo vs pasta resolvido em mesclarIndices e fromJSON');

  // meta com mesmas chaves em ordens diferentes deve ser igualAoRemoto === true
  const metaA: any = {
    sync: { chats: { a: { key: 'a', on: true, lastId: 1, at: 1 }, b: { key: 'b', on: false, lastId: 2, at: 1 } } },
    pastas: { '/p1': { path: '/p1', title: 'P1', ref: { type: 'channel', id: '1', hash: 'h1' }, lastId: 0, at: 1 }, '/p2': { path: '/p2', title: 'P2', ref: { type: 'channel', id: '2', hash: 'h2' }, lastId: 0, at: 1 } },
  };
  const metaB: any = {
    sync: { chats: { b: { at: 1, lastId: 2, on: false, key: 'b' }, a: { at: 1, lastId: 1, on: true, key: 'a' } } },
    pastas: { '/p2': { at: 1, lastId: 0, ref: { hash: 'h2', id: '2', type: 'channel' }, title: 'P2', path: '/p2' }, '/p1': { at: 1, lastId: 0, ref: { hash: 'h1', id: '1', type: 'channel' }, title: 'P1', path: '/p1' } },
  };
  const mOrdem = mesclarIndices(mk([], metaA), mk([], metaA), mk([], metaB));
  assert.strictEqual(mOrdem.igualAoRemoto, true, 'ordem de chaves em meta não deve gerar falso negativo');
  console.log('OK: jsonCanonico evita falso negativo por ordem de chaves em meta');

  // Toast XML do Windows: escapa caracteres XML e inclui mascote + atribuição x-Disk
  const xml = montarToastXml({ titulo: 'Unidade <Z:> & "OK"', corpo: "Pronta p' abrir", iconePath: path.join(tmp, 'icon.png'), silent: true });
  assert.ok(xml.includes('Unidade &lt;Z:&gt; &amp; &quot;OK&quot;'), 'titulo escapado');
  assert.ok(xml.includes('Pronta p&apos; abrir'), 'corpo escapado');
  assert.ok(xml.includes('placement="appLogoOverride"') && xml.includes('file:///'), 'logo em file://');
  assert.ok(xml.includes('<text placement="attribution">x-Disk</text>'), 'atribuição x-Disk');
  assert.ok(xml.includes('<audio silent="true"/>'), 'modo silencioso');
  console.log('OK: montarToastXml gera XML seguro para notificações do Windows');

  // Envio rápido pelo entalho: copia arquivo, pasta recursiva e evita sobrescrever
  const srcDir = path.join(tmp, 'src-drop');
  const dstDir = path.join(tmp, 'dst-drive');
  fs.mkdirSync(path.join(srcDir, 'Fotos'), { recursive: true });
  fs.mkdirSync(dstDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'nota.txt'), 'ola');
  fs.writeFileSync(path.join(srcDir, 'Fotos', 'a.jpg'), 'img');
  fs.writeFileSync(path.join(dstDir, 'nota.txt'), 'ja-existe');
  const eventos: boolean[] = [];
  const resDrop = await copiarParaUnidade(
    [path.join(srcDir, 'nota.txt'), path.join(srcDir, 'Fotos')],
    dstDir,
    (p) => eventos.push(p.ativo),
  );
  assert.strictEqual(resDrop.enviados, 2);
  assert.strictEqual(resDrop.falhas.length, 0);
  assert.strictEqual(fs.readFileSync(path.join(dstDir, 'nota.txt'), 'utf8'), 'ja-existe', 'não sobrescreveu existente');
  assert.strictEqual(fs.readFileSync(path.join(dstDir, 'nota (2).txt'), 'utf8'), 'ola', 'renomeou colisão');
  assert.strictEqual(fs.readFileSync(path.join(dstDir, 'Fotos', 'a.jpg'), 'utf8'), 'img', 'copiou pasta recursivamente');
  assert.strictEqual(eventos[eventos.length - 1], false, 'encerrou progresso');
  const resAuto = await copiarParaUnidade([dstDir], dstDir);
  assert.strictEqual(resAuto.enviados, 0, 'bloqueou auto-cópia');
  assert.strictEqual(resAuto.falhas.length, 1, 'registrou erro de auto-cópia');
  console.log('OK: copiarParaUnidade envia arquivos/pastas sem sobrescrever');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('TUDO OK');
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
