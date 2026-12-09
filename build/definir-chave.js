// Grava a chave do app (my.telegram.org) que vai embutida no .exe.
// Uso: npm run build && node build/definir-chave.js 1234567 0123456789abcdef0123456789abcdef
let mod;
try {
  mod = require('../out/src/chave-api');
} catch {
  console.error('Erro: rode "npm run build" antes de definir a chave.');
  process.exit(1);
}
const { gravarChaveEmbutida, lerChaveEmbutida } = mod;
const [apiId, apiHash] = process.argv.slice(2);
if (!/^\d{3,12}$/.test(apiId || '') || !/^[a-f0-9]{32}$/i.test(apiHash || '')) {
  console.error('Uso: node build/definir-chave.js <api_id> <api_hash>');
  process.exit(1);
}
console.log('Gravado em', gravarChaveEmbutida(apiId, apiHash));
console.log('Conferência: api_id =', lerChaveEmbutida().apiId);
