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


/** 整版花柄：大朵花 + 叶片，用作整车包覆底纹 */
function floralLivery() {
  const rnd = mulberry32(1207);
  const out: string[] = [];
  const petalPalette = ['#f3a8c0', '#f7c3d3', '#ffffff', '#e88aa9'];
  const leafPalette = ['#7f9c88', '#68887a', '#93b09c'];

  const flower = (x: number, y: number, r: number, color: string, rot: number) => {
    const petals: string[] = [];
    for (let i = 0; i < 5; i++) {
      const a = rot + (i / 5) * 360;
      petals.push(
        `<ellipse cx="0" cy="${(-r * 0.58).toFixed(1)}" rx="${(r * 0.4).toFixed(1)}" ry="${(r * 0.6).toFixed(1)}" fill="${color}" transform="rotate(${a.toFixed(1)})"/>`,
      );
    }
    return `<g transform="translate(${x.toFixed(0)} ${y.toFixed(0)})">${petals.join('')}<circle r="${(r * 0.2).toFixed(1)}" fill="#e8b453"/></g>`;
  };

  const leafShape = (x: number, y: number, len: number, color: string, rot: number) =>
    `<g transform="translate(${x.toFixed(0)} ${y.toFixed(0)}) rotate(${rot.toFixed(0)})"><path d="M0 0 C ${len * 0.35} ${-len * 0.34} ${len * 0.72} ${-len * 0.62} ${len} 0 C ${len * 0.72} ${len * 0.44} ${len * 0.35} ${len * 0.34} 0 0 Z" fill="${color}" fill-opacity="0.95"/></g>`;

  const bow = (x: number, y: number, size: number) => `
    <g transform="translate(${x} ${y})">
      <path d="M0 0 C ${-size * 0.9} ${-size * 0.55} ${-size * 1.15} ${size * 0.6} 0 ${size * 0.18} Z" fill="#e8739a" fill-opacity="0.92"/>
      <path d="M0 0 C ${size * 0.9} ${-size * 0.55} ${size * 1.15} ${size * 0.6} 0 ${size * 0.18} Z" fill="#e8739a" fill-opacity="0.92"/>
      <circle r="${(size * 0.17).toFixed(1)}" fill="#c9567c"/>
      <path d="M0 ${size * 0.16} C ${-size * 0.1} ${size * 0.75} ${-size * 0.5} ${size * 0.95} ${-size * 0.62} ${size * 1.25}" stroke="#e8739a" stroke-width="${(size * 0.14).toFixed(1)}" fill="none" stroke-linecap="round"/>
      <path d="M0 ${size * 0.16} C ${size * 0.12} ${size * 0.7} ${size * 0.5} ${size * 0.9} ${size * 0.55} ${size * 1.2}" stroke="#e8739a" stroke-width="${(size * 0.14).toFixed(1)}" fill="none" stroke-linecap="round"/>
    </g>`;

  // 3×3 大花簇，花朵直径约 240~360px，2.4m 一格时接近真实彩绘尺寸
  for (let gy = 0; gy < 3; gy++) {
    for (let gx = 0; gx < 3; gx++) {
      const cx = gx * 400 + 130 + rnd() * 150;
      const cy = gy * 400 + 130 + rnd() * 150;
      const base = 100 + rnd() * 55;

      for (let l = 0; l < 6; l++) {
        out.push(
          leafShape(
            cx + (rnd() - 0.5) * 240,
            cy + (rnd() - 0.5) * 240,
            base * (0.75 + rnd() * 0.8),
            leafPalette[Math.floor(rnd() * leafPalette.length)],
            rnd() * 360,
          ),
        );
      }
      out.push(flower(cx, cy, base, petalPalette[Math.floor(rnd() * petalPalette.length)], rnd() * 72));
      for (let f = 0; f < 2; f++) {
        out.push(
          flower(
            cx + (rnd() - 0.5) * 260,
            cy + (rnd() - 0.5) * 260,
            base * (0.45 + rnd() * 0.28),
            petalPalette[Math.floor(rnd() * petalPalette.length)],
            rnd() * 72,
          ),
        );
      }
      if (rnd() > 0.62) out.push(bow(cx + (rnd() - 0.5) * 180, cy + (rnd() - 0.5) * 180, 46 + rnd() * 26));
      for (let d = 0; d < 5; d++) {
        out.push(
          `<circle cx="${(cx + (rnd() - 0.5) * 330).toFixed(0)}" cy="${(cy + (rnd() - 0.5) * 330).toFixed(0)}" r="${(2 + rnd() * 3).toFixed(1)}" fill="#ffffff" fill-opacity="${(0.4 + rnd() * 0.4).toFixed(2)}"/>`,
        );
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048" viewBox="0 0 1200 1200">${out.join('')}</svg>`;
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
  { id: 'floral-livery', name: '花柄整版', tags: ['花', '整版', '包覆', 'livery', '花柄', '蝴蝶结'], svg: floralLivery() },
];