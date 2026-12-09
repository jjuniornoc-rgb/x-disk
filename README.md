<p align="center">
  <img src="assets/icon.png" width="112" alt="Mascote do x-Disk">
</p>

<h1 align="center">x-Disk</h1>

<p align="center">
  <b>Transforme o Telegram em uma unidade de disco ilimitada no Windows.</b><br>
  Monte sua conta como uma letra no Explorador de Arquivos (ex.: <code>X:</code>), com tudo guardado em um canal privado seu.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/vers%C3%A3o-2.0.1-7DF0C4?style=for-the-badge&labelColor=0B0B0E" alt="Versão 2.0.1">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0B0B0E?style=for-the-badge&logo=windows&logoColor=7DF0C4" alt="Windows 10 e 11">
  <img src="https://img.shields.io/badge/idioma-pt--BR-7DF0C4?style=for-the-badge&labelColor=0B0B0E" alt="Português do Brasil">
  <img src="https://img.shields.io/badge/licen%C3%A7a-MIT-0B0B0E?style=for-the-badge" alt="Licença MIT">
</p>

<p align="center">
  <a href="../../releases/latest/download/x-Disk-Instalador.exe"><b>⬇ Baixar Instalador</b></a> &nbsp;·&nbsp;
  <a href="../../releases/latest/download/x-Disk-Portatil.exe"><b>⬇ Baixar Versão Portátil</b></a>
</p>

![x-Disk: Telegram vira um HD ilimitado no seu PC](docs/imagens/capa-xdisk.png)

---

## Sumário
- [O que é](#o-que-é)
- [Download e instalação](#download-e-instalação)
- [Recursos](#recursos)
- [Tour pela interface](#tour-pela-interface)
- [Como funciona por dentro](#como-funciona-por-dentro)
- [Perguntas frequentes](#perguntas-frequentes)
- [Compilar a partir do código](#compilar-a-partir-do-código)
- [Estrutura do projeto](#estrutura-do-projeto)
- [Segurança e privacidade](#segurança-e-privacidade)
- [Licença e créditos](#licença-e-créditos)

---

## O que é

O **x-Disk** transforma sua conta do Telegram em uma **unidade local no Windows** (como **x-Disk (X:)**). Você copia, abre, move, renomeia e apaga arquivos direto pelo Explorador de Arquivos — enquanto o motor local divide arquivos maiores que 1,9 GB em partes e guarda tudo no canal privado **x-Disk** da sua própria conta.

![Tela principal do x-Disk com a unidade X: montada](docs/imagens/unidade-xdisk.png)

---

## Download e instalação

| Arquivo | Para quem |
|---|---|
| [**x-Disk-Instalador.exe**](../../releases/latest/download/x-Disk-Instalador.exe) | Instala com atalho, inicia com o Windows e já inclui o WinFsp |
| [**x-Disk-Portatil.exe**](../../releases/latest/download/x-Disk-Portatil.exe) | Roda sem instalar; guarda tudo na pasta `x-Disk-dados` ao lado do `.exe` |

1. Baixe uma das opções acima em [Releases](../../releases).
2. Se o SmartScreen exibir *"O Windows protegeu o computador"*, clique em **Mais informações › Executar assim mesmo** (o build aberto não possui assinatura paga).
3. Autorize a instalação do **WinFsp** quando solicitado para liberar arquivos de qualquer tamanho.
4. Faça login pelo **QR Code** (ou telefone) e a unidade aparece montada automaticamente.

**Requisitos:** Windows 10 ou 11 (64 bits) e uma conta do Telegram.

---

## Recursos

- **Interface Spotlight + Mascote:** painel minimalista em tema escuro com o gatinho menta reativo (12 humores configuráveis em **Opções › Aparência**).
- **Entalho / Ilha flutuante:** barra opcional no topo da tela para arrastar arquivos e pastas direto para a unidade, acompanhar transferências e abrir o disco em 1 clique (oculta automaticamente em jogos e vídeos em tela cheia).
- **Login salvo e flexível:** QR Code, telefone (com 2FA) e `api_id`/`api_hash` informados na própria tela ou embutidos no build, protegidos com **DPAPI**.
- **Arquivos sem limite de tamanho:** divisão automática em partes de até 1,9 GB com leitura sob demanda (streaming para vídeos, prévias e ícones).
- **Pastas ↔ Canais privados:** cada pasta criada na raiz da unidade vira um canal privado no Telegram, e canais privados criados pelo celular viram pastas no PC.
- **Sincronizar conversas:** importa arquivos de Mensagens Salvas, grupos e canais escolhidos para `\Telegram\<conversa>\<categoria>` sem duplicar dados.
- **Vários computadores:** índice sincronizado no canal com mesclagem em 3 vias e histórico das 10 últimas versões para restauração.
- **Lixeira integrada:** arquivos apagados vão para `\Lixeira` e ficam guardados por 30 dias antes da remoção definitiva.
- **Miniaturas e prévias rápidas:** cache inteligente do início/fim dos arquivos (`src/previas.ts`) e pré-carregador de miniaturas em segundo plano (`src/miniaturas.ts`).
- **Console de Registro ao vivo:** filtros por `Motor`, `rclone` e `Erros`, além de arquivo `registro.log`.

---

## Tour pela interface

| | |
|---|---|
| ![Entalho flutuante do x-Disk](docs/imagens/entalho-xdisk.png) | ![Aparência: Entalho, Ilha e Humor do Gatinho](docs/imagens/opcoes-aparencia.png) |
| **Entalho / Ilha flutuante:** arraste arquivos direto no topo da tela. | **Aparência:** escolha entre Entalho, Ilha e o humor do mascote. |
| ![Login por QR Code](docs/imagens/login-qr.png) | ![Login por telefone](docs/imagens/login-telefone.png) |
| **Login por QR Code:** conecte apontando a câmera no celular. | **Login por telefone:** código pelo app do Telegram ou SMS. |
| ![Reconectando com login salvo](docs/imagens/login-salvo.png) | ![Sincronizar conversas](docs/imagens/sync-conversas.png) |
| **Login salvo:** entra direto ao abrir e após reiniciar o PC. | **Sincronizar:** escolha quais conversas entram em `\Telegram`. |
| ![Pastas que viram canais privados](docs/imagens/pastas-canais.png) | ![Performance e cache de prévias](docs/imagens/opcoes-performance.png) |
| **Pastas ↔ Canais privados:** sincronização nos dois sentidos. | **Performance:** pré-carregador de miniaturas e cache de prévias. |

![Registro de eventos ao vivo do x-Disk](docs/imagens/registro-console.png)

> As telas acima usam dados de exemplo.

---

## Como funciona por dentro

![Arquitetura do x-Disk: Explorador, Unidade local, Motor do x-Disk e Telegram](docs/imagens/arquitetura-xdisk.png)

```
Explorador do Windows ──► X: (WinFsp + rclone, cache local)
                              │ WebDAV em 127.0.0.1 (porta aleatória + token)
                              ▼
                     servidor local (src/webdav.ts)
                       │ índice: pastas/arquivos → mensagens (src/index-store.ts)
                       ▼
                     Telegram — canal privado "x-Disk" (src/telegram.ts, GramJS/MTProto)
```

- Cada arquivo vira uma mensagem (documento) no canal privado; acima de 1,9 GB é dividido em partes transparentes.
- O **índice** fica salvo localmente e espelhado no canal (mensagem fixada) com histórico de versões e merge em 3 vias entre PCs.
- A leitura é sob demanda: vídeos e miniaturas leem apenas os trechos necessários (e o bloco de ícones no cabeçalho PE de `.exe`/`.dll`).
- O servidor WebDAV aceita somente conexões locais (`127.0.0.1`) autenticadas com token aleatório por sessão.

---

## Perguntas frequentes

**É grátis?** Sim. O armazenamento vem da sua própria conta do Telegram, sem precisar de assinatura Premium.

**Alguém vê meus arquivos?** Não. Tudo fica em canais privados da sua conta, sem servidor intermediário nem telemetria.

**Se eu desinstalar, perco os arquivos?** Não. Ao instalar novamente e entrar na mesma conta, o x-Disk localiza o canal e restaura seu índice.

**Para que não serve?** Para arquivos alterados dezenas de vezes por segundo (bancos de dados vivos, jogos instalados). É ideal para fotos, vídeos, documentos, instaladores e backups.

**Precisa do WinFsp?** O instalador já traz o WinFsp. Sem ele, o x-Disk usa o modo nativo do Windows (`net use`), limitado a 50 MB por arquivo.

---

## Compilar a partir do código

Requer **Windows 10/11** e **Node.js 20+** (ou **Bun**).

```powershell
git clone https://github.com/jjuniornoc-rgb/x-disk.git
cd x-disk
npm install
```

1. **Chave do app no Telegram (opcional no build):** você pode informar `api_id`/`api_hash` direto na tela de login. Para embutir no build (`src/chave-api.dat`, ignorado pelo git):
   ```powershell
   npm run build
   node build/definir-chave.js <api_id> <api_hash>
   ```
   Use apenas uma chave própria gerada em [my.telegram.org](https://my.telegram.org) → *API development tools*.
2. **Binários em `vendor/`** (não ficam no repositório):
   - `vendor/rclone.exe` — [rclone para Windows 64 bits](https://rclone.org/downloads/) (MIT)
   - `vendor/winfsp.msi` — [WinFsp 2.x](https://github.com/winfsp/winfsp/releases) (GPLv3 com exceção FLOSS)
3. **Executar, testar e empacotar:**
   - `rodar.bat` — compila e abre o app em desenvolvimento
   - `npm test` — executa a suíte de testes (`sync`, `pastas`, `login/cache`, `ícones` e `drive`)
   - `build.bat` — gera instalador e portátil em `dist\`

---

## Estrutura do projeto

| Pasta / arquivo | Função |
|---|---|
| `main.ts`, `preload.ts` | processo principal do Electron, bandeja, notificações e ponte IPC |
| `renderer/` | telas HTML, Tailwind CSS v4 (`input.css`), `app.ts`, `entalho.ts` e `mascote.ts` |
| `src/engine.ts` | orquestrador: login, índice, WebDAV, montagem e ciclos de sync |
| `src/telegram.ts` | cliente MTProto (GramJS), envio/leitura em partes e metadados de mídia |
| `src/webdav.ts` | servidor WebDAV local usado pelo rclone / Windows |
| `src/index-store.ts` | árvore de pastas/arquivos, lixeira e backup versionado |
| `src/mount.ts` | montagem com rclone + WinFsp (ou `net use`) e verificação SHA-256 dos binários |
| `src/sync.ts`, `src/pastas.ts` | sincronização de conversas e espelhamento bidirecional Pastas ↔ Canais |
| `src/previas.ts`, `src/miniaturas.ts` | cache de prévias (início/fim) e pré-carregador de miniaturas no Windows |
| `src/entalho.ts`, `src/notificar.ts` | janela flutuante do Entalho / Ilha e notificações nativas |
| `test/` | testes automatizados (`npm test`) |
| `build/` | geração de ícone, `installer.nsh`, proteção (`bytenode`) e empacotamento |
| `docs/imagens/` | capturas e diagramas deste README |

> **Regra crítica:** nunca use `fs.*Sync` em letras de unidade no processo principal — como ele mesmo serve o WebDAV da unidade, chamadas síncronas causam deadlock. Use sempre `fs.promises`.

---

## Segurança e privacidade

- **Conta própria:** sessão, índice e canais pertencem apenas à sua conta do Telegram.
- **Credenciais cifradas:** tokens e chaves são protegidos com **DPAPI** (`safeStorage` do Electron).
- **Zero telemetria:** nenhuma conexão externa além do Telegram oficial.
- **Boas práticas:** o Telegram não substitui backup redundante; mantenha cópia extra de arquivos insubstituíveis.

---

## Licença e créditos

Distribuído sob licença **MIT** ([LICENCA.txt](LICENCA.txt)). Projeto independente, sem afiliação com o Telegram.

Tecnologias utilizadas: [Electron](https://www.electronjs.org/) (MIT), [GramJS](https://github.com/gram-js/gramjs) (MIT), [rclone](https://rclone.org/) (MIT) e **WinFsp - Windows File System Proxy**, Copyright (C) Bill Zissimopoulos ([github.com/winfsp/winfsp](https://github.com/winfsp/winfsp)) — GPLv3 com exceção FLOSS (licença em `vendor/LICENSE-winfsp.txt`).
