// Confere se os arquivos binários obrigatórios existem antes de gerar o instalador.
const fs = require('fs');
const path = require('path');

const raiz = path.join(__dirname, '..');
const obrigatorios = [
  ['vendor/rclone.exe', 'Baixe o rclone para Windows 64 bits (veja README.md)'],
  ['vendor/winfsp.msi', 'Baixe o WinFsp 2.x (veja README.md)'],
];

const faltando = obrigatorios.filter(([rel]) => !fs.existsSync(path.join(raiz, rel)));
if (faltando.length) {
  console.error('Faltam arquivos obrigatórios para empacotar o instalador/portátil:');
  for (const [rel, dica] of faltando) console.error(`  - ${rel}: ${dica}`);
  process.exit(1);
}

// os binários vão no instalador e o .msi roda como administrador: só empacota o que foi conferido
const crypto = require('crypto');
const { HASHES_VENDOR } = require('../out/src/mount');
for (const [nome, esperado] of Object.entries(HASHES_VENDOR)) {
  const atual = crypto.createHash('sha256').update(fs.readFileSync(path.join(raiz, 'vendor', nome))).digest('hex');
  if (atual !== esperado) {
    console.error(`vendor/${nome} não confere (SHA256 ${atual}).`);
    console.error('Se você atualizou o binário de propósito, baixe da fonte oficial e troque o hash em src/mount.ts (HASHES_VENDOR).');
    process.exit(1);
  }
}

if (!fs.existsSync(path.join(raiz, 'src', 'chave-api.dat'))) {
  console.log('Aviso: src/chave-api.dat não encontrado; o usuário poderá informar api_id/api_hash na tela de login.');
}
