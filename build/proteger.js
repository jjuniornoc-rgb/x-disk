// Prepara os arquivos blindados em .dist-stage/ para o empacotamento (V8 bytecode + ofuscação).
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const esbuild = require('esbuild');
const JavaScriptObfuscator = require('javascript-obfuscator');

const ROOT = path.join(__dirname, '..');
const STAGE = path.join(ROOT, '.dist-stage');
const STAGE_OUT = path.join(STAGE, 'out');
const STAGE_REN = path.join(STAGE, 'renderer');

const OBF_OPTS = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.75,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.35,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  selfDefending: false,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 8,
  stringArray: true,
  stringArrayCallsTransform: true,
  stringArrayEncoding: ['rc4'],
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayThreshold: 0.85,
  transformObjectKeys: true,
  unicodeEscapeSequence: false,
};

function ofuscarArquivo(srcRel, dstPath, semConsole) {
  const srcPath = path.join(ROOT, srcRel);
  const raw = fs.readFileSync(srcPath, 'utf8');
  const min = esbuild.transformSync(raw, { minify: true, legalComments: 'none', target: 'es2022' }).code;
  const obf = JavaScriptObfuscator.obfuscate(min, { ...OBF_OPTS, disableConsoleOutput: !!semConsole }).getObfuscatedCode();
  fs.writeFileSync(dstPath, obf, 'utf8');
}

fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(STAGE_OUT, { recursive: true });
fs.mkdirSync(STAGE_REN, { recursive: true });

// 1. Empacota main + motor (src/*) e compila para bytecode V8 do Electron (.jsc)
const bundlePath = path.join(STAGE, 'main.bundle.js');
const jscPath = path.join(STAGE_OUT, 'main.jsc');

esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'out', 'main.js')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  minify: true,
  packages: 'external',
  sourcemap: false,
  legalComments: 'none',
  outfile: bundlePath,
});

const electronBin = require('electron');
const script = "const b=require('bytenode');b.compileFile({filename:process.argv[1],output:process.argv[2],compileAsModule:true});";
const res = spawnSync(electronBin, ['-e', script, bundlePath, jscPath], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: 'inherit',
});
if (res.status !== 0 || !fs.existsSync(jscPath) || fs.statSync(jscPath).size === 0) {
  throw new Error('Falha ao compilar main.jsc via bytenode.');
}
fs.rmSync(bundlePath, { force: true });
fs.writeFileSync(path.join(STAGE_OUT, 'main.js'), "'use strict';require('bytenode');require('./main.jsc');\n", 'utf8');

// 2. Minifica e ofusca preload e renderer (compativel com CSP script-src 'self')
ofuscarArquivo('out/preload.js', path.join(STAGE_OUT, 'preload.js'), false);
for (const arq of ['mascote.js', 'app.js', 'entalho.js']) {
  ofuscarArquivo(path.join('renderer', arq), path.join(STAGE_REN, arq), true);
}

console.log(`Blindagem concluída: main.jsc (${fs.statSync(jscPath).size} bytes) + preload/renderer ofuscados.`);
