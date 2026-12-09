// Chave do app no Telegram (api_id/api_hash de my.telegram.org), opcionalmente embutida no build.
// Quando ausente, o usuário pode informar diretamente na tela de login.
// Para embutir no build: npm run build && node build/definir-chave.js <api_id> <api_hash>
import fs from 'fs';
import path from 'path';

// o .dat fica em src/ (ao lado do .ts); o código compilado roda de out/src/
const ARQ = path.join(__dirname, '..', '..', 'src', 'chave-api.dat');
const K = Buffer.from('x-Disk-ApiKey-v1');
const xor = (b: Buffer): Buffer => Buffer.from(b.map((x, i) => x ^ K[i % K.length]!));

export interface ChaveApi { apiId: string; apiHash: string }

function lerChaveEmbutida(): ChaveApi | null {
  if (process.env.XDISK_API_ID && process.env.XDISK_API_HASH) {
    return { apiId: String(process.env.XDISK_API_ID), apiHash: String(process.env.XDISK_API_HASH) };
  }
  for (const p of [path.join(__dirname, '..', 'src', 'chave-api.dat'), ARQ]) {
    try {
      const j = JSON.parse(xor(Buffer.from(fs.readFileSync(p, 'utf8').trim(), 'base64')).toString('utf8')) as Partial<ChaveApi>;
      if (/^\d+$/.test(String(j.apiId)) && /^[a-f0-9]{32}$/i.test(String(j.apiHash))) return { apiId: String(j.apiId), apiHash: String(j.apiHash) };
    } catch {}
  }
  return null;
}

function gravarChaveEmbutida(apiId: string | number, apiHash: string, destino?: string): string {
  fs.writeFileSync(destino || ARQ, xor(Buffer.from(JSON.stringify({ apiId: String(apiId), apiHash: String(apiHash) }))).toString('base64'));
  return destino || ARQ;
}

export { lerChaveEmbutida, gravarChaveEmbutida };
