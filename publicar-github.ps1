# Publica o x-Disk no GitHub: código + README e, na página de Releases, o instalador e a versão
# portátil com NOMES FIXOS (x-Disk-Instalador.exe / x-Disk-Portatil.exe). Assim o link
#   https://github.com/<conta>/x-disk/releases/latest/download/x-Disk-Instalador.exe
# sempre aponta para a versão mais nova.
# Uso: rode build.bat antes e depois:  .\publicar-github.ps1
param([string]$Repo = "x-disk")
$ErrorActionPreference = "Continue"   # o gh escreve avisos no stderr; o PowerShell 5.1 trataria como erro
Set-Location $PSScriptRoot
function Assert-Ok([string]$Passo) {
    if ($LASTEXITCODE -ne 0) { Write-Error "Falha em: $Passo (código $LASTEXITCODE)"; exit 1 }
}

$Versao = (Get-Content package.json -Raw -Encoding UTF8 | ConvertFrom-Json).version
$inst = "dist\x-Disk-$Versao-instalador.exe"
$port = "dist\x-Disk-$Versao-portatil.exe"
if (-not (Test-Path $inst) -or -not (Test-Path $port)) { "Faltam os .exe da versão $Versao em dist\ (rode build.bat)"; exit 1 }

# segurança: a chave do app e os dados de login nunca vão para o repositório
$proibidos = git ls-files 2>$null | Select-String -Pattern 'chave-api\.dat$|x-Disk-dados|config\.json$|registro\.log$'
if ($proibidos) { "PARADO: arquivo sensível no git: $proibidos"; exit 1 }

gh auth status | Out-Null
Assert-Ok "gh auth status"
$login = gh api user --jq .login
Assert-Ok "gh api user --jq .login"
$id = gh api user --jq .id
Assert-Ok "gh api user --jq .id"
"Conta: $login  |  versão $Versao"

if (-not (Test-Path ".git")) { git init -b main | Out-Null; Assert-Ok "git init" }
if (-not (git config user.name 2>$null)) { git config user.name $login }
if (-not (git config user.email 2>$null)) { git config user.email "$id+$login@users.noreply.github.com" }
git add -A
$proibidos = git diff --cached --name-only | Select-String -Pattern 'chave-api\.dat$|x-Disk-dados|config\.json$|registro\.log$'
if ($proibidos) { "PARADO: arquivo sensível no commit: $proibidos"; exit 1 }
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) { git commit -q -m "x-Disk $Versao" -m "Telegram como HD ilimitado no Windows: unidade no Explorador, login por QR Code, sincronização, pastas = canais privados e vários computadores."; Assert-Ok "git commit" }

$desc = "Transforme o Telegram em um HD ilimitado no Windows: unidade no Explorador, login por QR Code, pastas que viram canais privados, sincronização e vários PCs. Grátis, código aberto (MIT) e em português."
$existe = gh repo view "$login/$Repo" --json name 2>$null
if (-not $existe) {
    gh repo create "$login/$Repo" --public --source . --remote origin --description $desc
    Assert-Ok "gh repo create"
} elseif (-not (git remote 2>$null | Select-String origin)) {
    git remote add origin "https://github.com/$login/$Repo.git"
    Assert-Ok "git remote add"
}
git push -u origin main
Assert-Ok "git push"

gh repo edit "$login/$Repo" --add-topic telegram --add-topic windows --add-topic cloud-storage --add-topic virtual-drive --add-topic electron --add-topic rclone --add-topic winfsp --add-topic backup --add-topic pt-br
Assert-Ok "gh repo edit"

# cópias com nome fixo para a Release
$tmp = Join-Path $env:TEMP "x-disk-release"
New-Item -ItemType Directory -Force $tmp | Out-Null
$a1 = Join-Path $tmp "x-Disk-Instalador.exe"; $a2 = Join-Path $tmp "x-Disk-Portatil.exe"
Copy-Item $inst $a1 -Force
Copy-Item $port $a2 -Force

$notas = @"
## x-Disk $Versao

Transforme o Telegram em um **HD ilimitado** no Windows: uma letra de unidade no Explorador de Arquivos, com tudo guardado em um canal privado da sua própria conta.

**Downloads:**
- **x-Disk-Instalador.exe:** instala com atalho, inicia com o Windows e já instala o WinFsp.
- **x-Disk-Portatil.exe:** roda sem instalar; guarda os dados na pasta x-Disk-dados ao lado do .exe.

Windows 10 e 11 (64 bits). Login por **QR Code** ou telefone, e o login fica salvo.

**Destaques:** unidade no Explorador sem limite de tamanho (arquivos grandes divididos em partes), sincronização de Mensagens Salvas, grupos e canais organizada por tipo, pastas que viram canais privados (e canais criados no celular viram pastas), vários computadores com a mesma unidade, ícones e miniaturas pré-carregados em segundo plano.

Se o Windows mostrar "O Windows protegeu o computador", clique em **Mais informações › Executar assim mesmo** (o programa não tem assinatura digital paga).
"@
$tag = "v$Versao"
gh release view $tag --repo "$login/$Repo" 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) { gh release upload $tag $a1 $a2 --repo "$login/$Repo" --clobber; Assert-Ok "gh release upload" }
else { $nf = Join-Path $tmp "notas.md"; [IO.File]::WriteAllText($nf, $notas, (New-Object Text.UTF8Encoding $false)); gh release create $tag $a1 $a2 --repo "$login/$Repo" --title "x-Disk $Versao" --notes-file $nf --latest; Assert-Ok "gh release create" }
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue

"PRONTO: https://github.com/$login/$Repo"
"RELEASE: https://github.com/$login/$Repo/releases/tag/$tag"
"LINK1: https://github.com/$login/$Repo/releases/latest/download/x-Disk-Instalador.exe"
"LINK2: https://github.com/$login/$Repo/releases/latest/download/x-Disk-Portatil.exe"
