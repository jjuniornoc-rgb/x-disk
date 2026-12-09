// Mascote Gatinho menta 3D animado com emoções para o x-Disk (painel + entalho).
(() => {
  type Emocao =
    | 'normal' | 'feliz' | 'rindo' | 'apaixonado' | 'descolado'
    | 'surpreso' | 'pensando' | 'bravo' | 'triste' | 'dormindo' | 'sucesso';

  const LISTA: { id: Emocao | 'auto'; label: string }[] = [
    { id: 'auto', label: 'Auto' },
    { id: 'normal', label: 'Normal' },
    { id: 'feliz', label: 'Feliz' },
    { id: 'rindo', label: 'Rindo' },
    { id: 'apaixonado', label: 'Apaixonado' },
    { id: 'descolado', label: 'Descolado' },
    { id: 'surpreso', label: 'Surpreso' },
    { id: 'pensando', label: 'Pensando' },
    { id: 'bravo', label: 'Bravo' },
    { id: 'triste', label: 'Triste' },
    { id: 'dormindo', label: 'Dormindo' },
    { id: 'sucesso', label: 'Sucesso' },
  ];

  let uidSeq = 0;

  function olhosDe(e: Emocao): string {
    switch (e) {
      case 'feliz':
        return `<g stroke="#141821" stroke-width="5.2" stroke-linecap="round" fill="none">
          <path d="M27 56 Q34 45 41 56"/><path d="M59 56 Q66 45 73 56"/>
        </g>`;
      case 'rindo':
        return `<g stroke="#141821" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round" fill="none">
          <path d="M26 48 L39 54 L26 60"/><path d="M74 48 L61 54 L74 60"/>
        </g><path d="M44 66 Q50 73 56 66" stroke="#141821" stroke-width="3.6" stroke-linecap="round" fill="none"/>`;
      case 'apaixonado':
        return `<g fill="#ff5d8f" class="m-pulso">
          <path d="M35 62 C27 55 24 49 29 45 C32 43 35 45 35 48 C35 45 38 43 41 45 C46 49 43 55 35 62Z"/>
          <path d="M65 62 C57 55 54 49 59 45 C62 43 65 45 65 48 C65 45 68 43 71 45 C76 49 73 55 65 62Z"/>
        </g>`;
      case 'descolado':
        return `<g>
          <rect x="20" y="45" width="26" height="16" rx="6" fill="#0d1017"/>
          <rect x="54" y="45" width="26" height="16" rx="6" fill="#0d1017"/>
          <path d="M46 51 H54" stroke="#0d1017" stroke-width="4" stroke-linecap="round"/>
          <path d="M24 49 L31 49" stroke="#5eead4" stroke-width="2.4" stroke-linecap="round" opacity=".75"/>
          <path d="M58 49 L65 49" stroke="#5eead4" stroke-width="2.4" stroke-linecap="round" opacity=".75"/>
        </g>`;
      case 'surpreso':
        return `<g fill="#141821">
          <ellipse cx="35" cy="54" rx="6.2" ry="8.5"/><ellipse cx="65" cy="54" rx="6.2" ry="8.5"/>
          <circle cx="33" cy="50" r="2.2" fill="#ffffff"/><circle cx="63" cy="50" r="2.2" fill="#ffffff"/>
          <circle cx="50" cy="69" r="3.4"/>
        </g>`;
      case 'pensando':
        return `<g fill="#141821" class="m-olhar">
          <rect x="31" y="44" width="9.5" height="20" rx="4.8"/>
          <rect x="61" y="44" width="9.5" height="20" rx="4.8"/>
          <circle cx="37.5" cy="49" r="2" fill="#ffffff"/><circle cx="67.5" cy="49" r="2" fill="#ffffff"/>
        </g>`;
      case 'bravo':
        return `<g>
          <rect x="29" y="48" width="10" height="16" rx="5" fill="#141821"/>
          <rect x="61" y="48" width="10" height="16" rx="5" fill="#141821"/>
          <path d="M25 43 L42 49" stroke="#141821" stroke-width="4.4" stroke-linecap="round"/>
          <path d="M75 43 L58 49" stroke="#141821" stroke-width="4.4" stroke-linecap="round"/>
        </g>`;
      case 'triste':
        return `<g>
          <rect x="29" y="48" width="10" height="17" rx="5" fill="#141821"/>
          <rect x="61" y="48" width="10" height="17" rx="5" fill="#141821"/>
          <path d="M25 48 L40 43" stroke="#141821" stroke-width="3.8" stroke-linecap="round"/>
          <path d="M75 48 L60 43" stroke="#141821" stroke-width="3.8" stroke-linecap="round"/>
          <path d="M73 64 C73 64 78 70 78 73 A5 5 0 0 1 68 73 C68 70 73 64 73 64Z" fill="#60a5fa" opacity=".9"/>
        </g>`;
      case 'dormindo':
        return `<g stroke="#141821" stroke-width="4.6" stroke-linecap="round" fill="none">
          <path d="M27 55 Q34 62 41 55"/><path d="M59 55 Q66 62 73 55"/>
        </g>
        <text x="72" y="34" fill="#d1fae5" font-size="14" font-weight="800" font-family="Segoe UI, sans-serif" class="m-zzz">z</text>
        <text x="81" y="23" fill="#a7f3d0" font-size="11" font-weight="800" font-family="Segoe UI, sans-serif" class="m-zzz2">z</text>`;
      case 'sucesso':
        return `<g fill="#141821">
          <path d="M35 43 L37.8 51.2 L46 54 L37.8 56.8 L35 65 L32.2 56.8 L24 54 L32.2 51.2Z"/>
          <path d="M65 43 L67.8 51.2 L76 54 L67.8 56.8 L65 65 L62.2 56.8 L54 54 L62.2 51.2Z"/>
        </g>`;
      case 'normal':
      default:
        return `<g fill="#141821" class="m-piscar">
          <rect x="29.5" y="43.5" width="10.5" height="22" rx="5.2"/>
          <rect x="60" y="43.5" width="10.5" height="22" rx="5.2"/>
        </g>`;
    }
  }

  function svgGatinho(emocao: Emocao): string {
    const id = `g${++uidSeq}`;
    const bochecha = emocao === 'apaixonado' || emocao === 'feliz' || emocao === 'rindo' ? '#ff9ebb' : '#f5b8c8';
    const bOp = emocao === 'apaixonado' ? '0.78' : '0.52';
    return `<svg viewBox="0 0 100 100" class="w-full h-full block overflow-visible mascote-svg em-${emocao}" aria-hidden="true">
      <defs>
        <radialGradient id="${id}b" cx="35%" cy="28%" r="72%">
          <stop offset="0%" stop-color="#d8fff0"/>
          <stop offset="48%" stop-color="#7df0c4"/>
          <stop offset="100%" stop-color="#2ea67a"/>
        </radialGradient>
        <radialGradient id="${id}s" cx="30%" cy="20%" r="45%">
          <stop offset="0%" stop-color="#ffffff" stop-opacity="0.55"/>
          <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <g class="m-corpo">
        <path d="M19 36 C13 8 24 -1 40 18 C44 23 47 25 50 25 C53 25 56 23 60 18 C76 -1 87 8 81 36 C88 46 90 58 87 71 C83 85 70 92 50 92 C30 92 17 85 13 71 C10 58 12 46 19 36 Z" fill="url(#${id}b)"/>
        <path d="M19 36 C13 8 24 -1 40 18 C44 23 47 25 50 25 C53 25 56 23 60 18 C76 -1 87 8 81 36 C88 46 90 58 87 71 C83 85 70 92 50 92 C30 92 17 85 13 71 C10 58 12 46 19 36 Z" fill="url(#${id}s)"/>
        <path d="M24 31 C21 15 27 10 37 22 C33 28 28 31 24 31 Z" fill="#f7c8d6" opacity="0.85"/>
        <path d="M76 31 C79 15 73 10 63 22 C67 28 72 31 76 31 Z" fill="#f7c8d6" opacity="0.85"/>
        <ellipse cx="24" cy="67" rx="6.2" ry="3.4" fill="${bochecha}" opacity="${bOp}"/>
        <ellipse cx="76" cy="67" rx="6.2" ry="3.4" fill="${bochecha}" opacity="${bOp}"/>
        ${olhosDe(emocao)}
      </g>
    </svg>`;
  }

  function aplicar(selectorOuEl: string | Element | null, emocao: Emocao): void {
    const els = typeof selectorOuEl === 'string'
      ? Array.from(document.querySelectorAll(selectorOuEl))
      : selectorOuEl ? [selectorOuEl] : [];
    for (const el of els) {
      if ((el as HTMLElement).dataset.emocao === emocao) continue;
      (el as HTMLElement).dataset.emocao = emocao;
      el.innerHTML = svgGatinho(emocao);
    }
  }

  function resolverDeEstado(s: any, opts?: { arrastando?: boolean; uploadAtivo?: boolean; temp?: Emocao | null; fixa?: string }): Emocao {
    if (opts?.fixa && opts.fixa !== 'auto') return opts.fixa as Emocao;
    if (opts?.arrastando) return 'surpreso';
    if (opts?.temp) return opts.temp;
    if (opts?.uploadAtivo || s?.activity?.length || s?.sync?.rodando) return 'pensando';
    if (s?.semRede) return 'triste';
    if (s?.mounted) return 'normal';
    if (s && (s.status === 'conectado' || s.status === 'montado')) return 'dormindo';
    return 'feliz';
  }

  (window as any).Mascote = { LISTA, aplicar, resolverDeEstado };
})();
