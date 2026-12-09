# x-Disk — Notas de Desenvolvimento (v2.0.1)

Visão geral, prints, arquitetura e instruções de build para usuários: veja [`README.md`](README.md).

## Regras importantes de código

- **Nunca use `fs.*Sync` em letras de unidade** no processo principal: ele mesmo serve os arquivos via WebDAV e uma chamada síncrona trava tudo (deadlock). Use `fs.promises`.
- **Chave do Telegram (`src/chave-api.dat`):** opcional no build e **nunca vai para o git** (quando ausente, pode ser informada na tela de login). Para embutir: `npm run build && node build/definir-chave.js <api_id> <api_hash>`. Nunca use chaves de apps oficiais do Telegram.
- **Dados e privacidade:** nenhum dado pessoal ou telefone real em código/exemplos (usar `+55 00 00000-0000`).
- **Binários em `vendor/`:** `vendor/rclone.exe` e `vendor/winfsp.msi` não ficam no repositório; ao atualizá-los, atualize também `HASHES_VENDOR` em `src/mount.ts` e valide com `node build/verificar-dist.js`.
- **Pastas de dados em execução:**
  - Instalado: `%APPDATA%\x-disk\dados`
  - Portátil: `x-Disk-dados` ao lado do `.exe` (`registro.log` fica dentro dessa pasta).

## Comandos

- `rodar.bat` — compila (`tsc` + Tailwind CSS v4) e abre o app em modo desenvolvimento
- `npm test` — roda a suíte em `out/test/` (`test-sync`, `test-pastas`, `test-login-cache`, `test-icones`, `test-drive`)
- `build.bat` — compila, valida hashes, aplica proteção (`build/proteger.js`) e gera instalador + portátil em `dist\`
- `publicar-github.ps1` — publica código e Release no GitHub com nomes fixos (`x-Disk-Instalador.exe` / `x-Disk-Portatil.exe`)

## Arquitetura da versão 2.0.1

- **Stack:** TypeScript estrito (`main.ts`, `preload.ts`, `src/*.ts`, `renderer/*.ts`, `test/*.ts`), Tailwind CSS v4 (`renderer/input.css`) e Electron 45.
- **Interface:** layout *Spotlight Minimalista* com barra lateral, mascote Gatinho menta (`renderer/mascote.ts` — 12 humores), console estruturado em `Registro` e janela flutuante **Entalho / Ilha** (`src/entalho.ts`, `renderer/entalho.html`, `renderer/entalho.ts`) com drag-and-drop e ocultação automática em tela cheia.
- **Motor:** WebDAV local (`src/webdav.ts`) + rclone/WinFsp (`src/mount.ts`), divisão em partes até 1,9 GB (`src/telegram.ts`), índice com merge em 3 vias, versões e **Lixeira** de 30 dias (`src/index-store.ts`), **Pastas ↔ Canais privados** bidirecional (`src/pastas.ts`), sincronização de conversas (`src/sync.ts`), cache de prévias (`src/previas.ts`) e pré-carregador de miniaturas (`src/miniaturas.ts`).
