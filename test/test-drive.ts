// Teste de ponta a ponta SEM Telegram: armazenamento falso em pasta local,
// servidor WebDAV real e montagem real com rclone + WinFsp.
// Uso: node test/test-drive.js
import fs from 'fs';
const fsp = fs.promises; // na unidade montada use SEMPRE async: o mesmo processo serve os arquivos
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import assert from 'assert';
import { IndexStore } from '../src/index-store';
import type { FileNode } from '../src/types';
import { DriveServer } from '../src/webdav';
import { Mounter, freeLetters } from '../src/mount';

class FakeStorage {
  [k: string]: any;
  constructor(dir) { this.dir = dir; this.n = 1; this.uploads = 0; this.deleted = []; fs.mkdirSync(dir, { recursive: true }); }
  async uploadFile(local, name, caption, onP) { const id = this.n++; fs.copyFileSync(local, path.join(this.dir, String(id))); this.uploads++; onP && onP(1); return { msgId: id, size: fs.statSync(local).size }; }
  async deleteMessages(ids) { for (const id of ids) { fs.rmSync(path.join(this.dir, String(id)), { force: true }); this.deleted.push(id); } }
  async *readRange(pt, s, e) { const id = typeof pt === 'object' ? pt.msgId : pt; const fd = fs.openSync(path.join(this.dir, String(id)), 'r'); try { let pos = s; while (pos <= e) { const len = Math.min(1 << 20, e - pos + 1); const b = Buffer.alloc(len); const r = fs.readSync(fd, b, 0, len, pos); if (!r) break; yield b.subarray(0, r); pos += r; } } finally { fs.closeSync(fd); } }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha1').update(b).digest('hex');

(async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'x-disk-test-'));
  const index = new IndexStore(path.join(base, 'indice.json'));
  const storage = new FakeStorage(path.join(base, 'fake-telegram'));
  const token = 'tok' + Date.now();
  const server = new DriveServer({ index, storage, tmpDir: path.join(base, 'temp'), token, log: console.log });
  const port = await server.listen(0);
  console.log('servidor na porta', port);

  // 1) testes HTTP diretos
  const H = { Authorization: `Bearer ${token}` };
  let r = await fetch(`http://127.0.0.1:${port}/`, { method: 'PROPFIND', headers: { ...H, Depth: '1' } });
  assert.strictEqual(r.status, 207);
  r = await fetch(`http://127.0.0.1:${port}/`, { method: 'PROPFIND' });
  assert.strictEqual(r.status, 401, 'sem token deve recusar');
  r = await fetch(`http://127.0.0.1:${port}/Pasta%20A`, { method: 'MKCOL', headers: H });
  assert.strictEqual(r.status, 201);
  const data = crypto.randomBytes(3 * 1024 * 1024 + 123);
  r = await fetch(`http://127.0.0.1:${port}/Pasta%20A/arquivo%20%C3%A7.bin`, { method: 'PUT', headers: H, body: data });
  assert.strictEqual(r.status, 201);
  r = await fetch(`http://127.0.0.1:${port}/Pasta%20A/arquivo%20%C3%A7.bin`, { headers: { ...H, Range: 'bytes=1048570-2097160' } });
  assert.strictEqual(r.status, 206);
  const part = Buffer.from(await r.arrayBuffer());
  assert.ok(part.equals(data.subarray(1048570, 2097161)), 'range incorreto');
  r = await fetch(`http://127.0.0.1:${port}/Pasta%20A/arquivo%20%C3%A7.bin`, { method: 'MOVE', headers: { ...H, Destination: `http://127.0.0.1:${port}/Pasta%20A/renomeado.bin` } });
  assert.strictEqual(r.status, 201);
  assert.ok(index.get('/Pasta A/renomeado.bin') && !index.get('/Pasta A/arquivo ç.bin'));
  assert.strictEqual(storage.uploads, 1, 'mover não pode reenviar');
  // COPY sobre si mesmo / para dentro de si não pode apagar a origem
  r = await fetch(`http://127.0.0.1:${port}/Pasta%20A`, { method: 'COPY', headers: { ...H, Destination: `http://127.0.0.1:${port}/Pasta%20A` } });
  assert.strictEqual(r.status, 400);
  r = await fetch(`http://127.0.0.1:${port}/Pasta%20A`, { method: 'COPY', headers: { ...H, Destination: `http://127.0.0.1:${port}/Pasta%20A/sub` } });
  assert.strictEqual(r.status, 400);
  assert.ok(index.get('/Pasta A/renomeado.bin'), 'COPY sobre si mesmo apagou a origem');
  // modo net use: token no prefixo da URL, e os hrefs voltam com o prefixo
  r = await fetch(`http://127.0.0.1:${port}/${token}/`, { method: 'PROPFIND', headers: { Depth: '1' } });
  assert.strictEqual(r.status, 207);
  assert.ok((await r.text()).includes(`<D:href>/${token}/Pasta%20A/</D:href>`), 'href sem prefixo');
  r = await fetch(`http://127.0.0.1:${port}/outro/`, { method: 'PROPFIND' });
  assert.strictEqual(r.status, 401, 'prefixo errado deve recusar');
  console.log('OK: HTTP (PROPFIND, MKCOL, PUT, Range, MOVE, COPY, token, prefixo)');

  // 2) montagem real
  const letter = (await freeLetters()).reverse()[0];
  const mounter = new Mounter({ rclonePath: path.join(__dirname, '..', '..', 'vendor', 'rclone.exe'), cacheDir: path.join(base, 'cache'), log: (...a) => console.log(...a) });
  const m = await mounter.mount({ letter, port, token, label: 'x-DiskTeste', cacheSizeGB: 1 });
  console.log('montado', m);
  try {
    const root = `${letter}:\\`;
    const ls = await fsp.readdir(root);
    assert.deepStrictEqual(ls, ['Pasta A']);
    const got = await fsp.readFile(path.join(root, 'Pasta A', 'renomeado.bin'));
    assert.strictEqual(sha(got), sha(data), 'leitura pela unidade difere');
    console.log('OK: leitura pela unidade', letter);

    await fsp.mkdir(path.join(root, 'Nova Pasta', 'Sub'), { recursive: true });
    const big = crypto.randomBytes(12 * 1024 * 1024);
    await fsp.writeFile(path.join(root, 'Nova Pasta', 'Sub', 'grande.dat'), big);
    await fsp.writeFile(path.join(root, 'nota.txt'), 'olá x-Disk');
    await fsp.rename(path.join(root, 'nota.txt'), path.join(root, 'Nova Pasta', 'nota-movida.txt'));
    // espera o write-back do rclone enviar
    for (let i = 0; i < 60; i++) {
      const n = index.get('/Nova Pasta/Sub/grande.dat') as FileNode;
      const t = index.get('/Nova Pasta/nota-movida.txt') as FileNode;
      if (n && n.size === big.length && t && t.size > 0 && !index.get('/nota.txt')) break;
      await sleep(500);
    }
    const n = index.get('/Nova Pasta/Sub/grande.dat') as FileNode;
    assert.ok(n && n.size === big.length, 'arquivo grande não chegou ao índice');
    const chunks = [];
    for (const p of n.parts) for await (const b of storage.readRange(p, 0, p.size - 1)) chunks.push(b);
    assert.strictEqual(sha(Buffer.concat(chunks)), sha(big), 'conteúdo enviado difere');
    assert.ok(index.get('/Nova Pasta/nota-movida.txt'), 'renomear entre pastas falhou');
    console.log('OK: escrita, pastas e mover pela unidade');

    await fsp.rm(path.join(root, 'Nova Pasta'), { recursive: true, force: true });
    for (let i = 0; i < 40 && index.get('/Nova Pasta'); i++) await sleep(500);
    assert.ok(!index.get('/Nova Pasta'), 'apagar pasta falhou');
    assert.ok(index.get('/Lixeira/Nova Pasta/Sub/grande.dat'), 'pasta apagada pelo Explorer vai para a lixeira com a estrutura');
    assert.strictEqual(storage.deleted.length, 0, 'na lixeira nada sai do Telegram');
    // o rclone guarda a listagem por 10s (--dir-cache-time): espera a \Lixeira nova aparecer
    for (let i = 0; i < 30; i++) { try { await fsp.access(path.join(root, 'Lixeira', 'Nova Pasta', 'Sub', 'grande.dat')); break; } catch { await sleep(500); } }
    await fsp.rm(path.join(root, 'Lixeira'), { recursive: true, force: true });
    for (let i = 0; i < 40 && index.get('/Lixeira/Nova Pasta/Sub/grande.dat'); i++) await sleep(500);
    assert.ok(storage.deleted.length >= 2, 'esvaziar a lixeira pela unidade apaga as mensagens');
    console.log('OK: apagar pasta vai para a lixeira; esvaziar apaga; mensagens apagadas:', storage.deleted.length);
  } finally {
    await mounter.unmount();
    await server.close();
  }
  console.log('\nTODOS OS TESTES PASSARAM');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
