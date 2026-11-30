/**
 * 内置素材：项目自带的透明底图案（SVG 生成，无第三方素材授权问题）。
 * 用于「素材中心 → 内置」以及无网络时的 AI 贴花回退。
 */

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const head = (defs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 640 640">${defs}`;

function sakura() {
  const rnd = mulberry32(7);
  const petals: string[] = [];
  for (let i = 0; i < 26; i++) {
    const x = 40 + rnd() * 560;
    const y = 40 + rnd() * 560;
    const s = 0.5 + rnd() * 1.1;
    const rot = rnd() * 360;
    const hue = 330 + rnd() * 20;
    petals.push(
      `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot.toFixed(0)}) scale(${s.toFixed(2)})">
        <path d="M0 0 C 16 -26 44 -26 46 0 C 46 24 22 32 0 46 C -22 32 -46 24 -46 0 C -44 -26 -16 -26 0 0 Z"
          fill="hsl(${hue.toFixed(0)} 82% 78%)" fill-opacity="0.92"/>
        <path d="M0 2 L 0 34" stroke="hsl(${hue.toFixed(0)} 60% 55%)" stroke-width="2" stroke-opacity="0.5"/>
      </g>`,
    );
  }
  return head() + petals.join('') + '</svg>';
}

function neonStars() {
  const rnd = mulberry32(21);
  const defs = `<defs><filter id="g"><feGaussianBlur stdDeviation="6"/></filter></defs>`;
  const out: string[] = [];
  for (let i = 0; i < 16; i++) {
    const x = 60 + rnd() * 520;
    const y = 60 + rnd() * 520;
    const r = 12 + rnd() * 34;
    const c = rnd() > 0.5 ? '#37e6ff' : '#ff4fa3';
    const star = `M0 ${-r} L ${r * 0.18} ${-r * 0.18} L ${r} 0 L ${r * 0.18} ${r * 0.18} L 0 ${r} L ${-r * 0.18} ${r * 0.18} L ${-r} 0 L ${-r * 0.18} ${-r * 0.18} Z`;
    out.push(
      `<g transform="translate(${x.toFixed(0)} ${y.toFixed(0)})"><path d="${star}" fill="${c}" opacity="0.65" filter="url(#g)"/><path d="${star}" fill="#ffffff" opacity="0.95"/></g>`,
    );
  }
  return head(defs) + out.join('') + '</svg>';
}

function speedLines() {
  const rnd = mulberry32(5);
  const out: string[] = [];
  for (let i = 0; i < 18; i++) {
    const y = rnd() * 640;
    const h = 4 + rnd() * 22;
    const w = 180 + rnd() * 460;
    const x = -60 + rnd() * 320;
    const hue = rnd() > 0.5 ? 190 : 320;
    out.push(
      `<rect x="${x.toFixed(0)}" y="${y.toFixed(0)}" width="${w.toFixed(0)}" height="${h.toFixed(0)}" rx="${(h / 2).toFixed(0)}" fill="hsl(${hue} 95% 62%)" opacity="${(0.18 + rnd() * 0.5).toFixed(2)}" transform="rotate(-24 320 320)"/>`,
    );
  }
  return head() + out.join('') + '</svg>';
}

function circuit() {
  const rnd = mulberry32(11);
  const out: string[] = [];
  for (let i = 0; i < 12; i++) {
    let x = Math.round(rnd() * 560 / 20) * 20 + 40;
    let y = Math.round(rnd() * 560 / 20) * 20 + 40;
    let d = `M${x} ${y}`;
    for (let s = 0; s < 5; s++) {
      if (rnd() > 0.5) x += (rnd() > 0.5 ? 1 : -1) * (40 + Math.round(rnd() * 3) * 20);
      else y += (rnd() > 0.5 ? 1 : -1) * (40 + Math.round(rnd() * 3) * 20);
      d += ` L${x} ${y}`;
    }
    out.push(`<path d="${d}" fill="none" stroke="#2ff0d0" stroke-width="3" stroke-opacity="0.85" stroke-linecap="round"/>`);
    out.push(`<circle cx="${x}" cy="${y}" r="5" fill="#e9fffb"/>`);
  }
  return head() + out.join('') + '</svg>';
}

function camo() {
  const rnd = mulberry32(33);
  const colors = ['#f7a8c4', '#ff5f9e', '#3ac9e8', '#1b2440'];
  const out: string[] = [];
  for (let i = 0; i < 16; i++) {
    const cx = rnd() * 640;
    const cy = rnd() * 640;
    const r = 50 + rnd() * 130;
    const pts: string[] = [];
    const n = 9;
    for (let p = 0; p < n; p++) {
      const a = (p / n) * Math.PI * 2;
      const rr = r * (0.55 + rnd() * 0.6);
      pts.push(`${(cx + Math.cos(a) * rr).toFixed(0)},${(cy + Math.sin(a) * rr).toFixed(0)}`);
    }
    out.push(`<polygon points="${pts.join(' ')}" fill="${colors[i % colors.length]}" fill-opacity="0.78"/>`);
  }
  return head() + out.join('') + '</svg>';
}

function halo() {
  const defs = `<defs>
    <radialGradient id="h1"><stop offset="0" stop-color="#fff4fb" stop-opacity="0.95"/><stop offset="0.55" stop-color="#ff5fa8" stop-opacity="0.55"/><stop offset="1" stop-color="#6a1b9a" stop-opacity="0"/></radialGradient>
    <radialGradient id="h2"><stop offset="0.4" stop-color="#37e6ff" stop-opacity="0"/><stop offset="0.85" stop-color="#37e6ff" stop-opacity="0.5"/><stop offset="1" stop-color="#37e6ff" stop-opacity="0"/></radialGradient>
  </defs>`;
  return (
    head(defs) +
    `<circle cx="320" cy="320" r="260" fill="url(#h1)"/><circle cx="320" cy="320" r="210" fill="url(#h2)"/>
     <circle cx="320" cy="320" r="300" fill="none" stroke="#ffd7ec" stroke-width="4" stroke-opacity="0.6"/>
     <circle cx="320" cy="320" r="176" fill="none" stroke="#bff4ff" stroke-width="2" stroke-opacity="0.5"/></svg>`
  );
}

function grid() {
  const out: string[] = [];
  for (let i = 0; i <= 14; i++) {
    const p = i * 48;
    out.push(`<line x1="${p}" y1="0" x2="${p - 120}" y2="640" stroke="#7b61ff" stroke-width="2.5" stroke-opacity="0.65"/>`);
    out.push(`<line x1="0" y1="${p}" x2="640" y2="${p}" stroke="#25e8c8" stroke-width="1.6" stroke-opacity="0.4"/>`);
  }
  return head() + out.join('') + '</svg>';
}

function bolt() {
  const defs = `<defs><filter id="b"><feGaussianBlur stdDeviation="10"/></filter></defs>`;
  const shape = 'M360 30 L200 330 L300 330 L232 610 L470 260 L352 260 L430 30 Z';
  return (
    head(defs) +
    `<path d="${shape}" fill="#ffe14d" opacity="0.7" filter="url(#b)"/>
     <path d="${shape}" fill="#fff9d0" stroke="#ff9f1c" stroke-width="4"/></svg>`
  );
}

function waves() {
  const out: string[] = [];
  const rows = 8;
  for (let r = rows; r >= 0; r--) {
    for (let c = -1; c <= 9; c++) {
      const cx = c * 80 + (r % 2 ? 40 : 0);
      const cy = r * 60 + 120;
      const color = (r + c) % 2 ? '#f7a8c4' : '#8be6ff';
      out.push(
        `<path d="M${cx - 44} ${cy} a44 44 0 0 1 88 0" fill="none" stroke="${color}" stroke-width="4" stroke-opacity="0.8"/>`,
        `<path d="M${cx - 30} ${cy} a30 30 0 0 1 60 0" fill="none" stroke="${color}" stroke-width="3" stroke-opacity="0.55"/>`,
        `<path d="M${cx - 16} ${cy} a16 16 0 0 1 32 0" fill="none" stroke="${color}" stroke-width="2" stroke-opacity="0.4"/>`,
      );
    }
  }
  return head() + out.join('') + '</svg>';
}

export interface BuiltinPattern {
  id: string;
  name: string;
  tags: string[];
  svg: string;
}

export const BUILTIN_PATTERNS: BuiltinPattern[] = [
  { id: 'sakura', name: '樱花乱舞', tags: ['樱花', 'sakura', '粉色', '和风'], svg: sakura() },
  { id: 'neon-stars', name: '霓虹星屑', tags: ['星星', '霓虹', '赛博', 'cyan'], svg: neonStars() },
  { id: 'speed-lines', name: '疾走残影', tags: ['速度线', '竞速', '动感'], svg: speedLines() },
  { id: 'circuit', name: '电路脉冲', tags: ['电路', '科技', '赛博'], svg: circuit() },
  { id: 'camo', name: '痛色迷彩', tags: ['迷彩', 'camo', '涂装'], svg: camo() },
  { id: 'halo', name: '光环', tags: ['光环', '渐变', '光晕'], svg: halo() },
  { id: 'grid', name: '赛博格网', tags: ['网格', 'retro', '波普'], svg: grid() },
  { id: 'bolt', name: '雷鸣', tags: ['闪电', '黄色', '能量'], svg: bolt() },
  { id: 'waves', name: '青海波', tags: ['和风', '波纹', '青海波'], svg: waves() },
];