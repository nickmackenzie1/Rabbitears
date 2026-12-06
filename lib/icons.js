// Station marks: an original icon per channel, drawn from its call letters,
// a shape and a colour. Drop your own image in data/logos/<channel id>.svg|png|jpg|webp
// and it's used instead.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Default colours, picked by channel number so neighbours differ.
const PALETTE = ['#FF6A1A', '#2F6FED', '#E8B400', '#1FA37A', '#D43F6B', '#7A5AF5', '#00A6C8', '#F2EEE6'];
const SHAPES = ['tv', 'circle', 'square', 'pill', 'diamond', 'shield'];
// Dark text on light colours, light text on dark ones.
const ink = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  const lum = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return lum > 150 ? '#0b0b0b' : '#F2EEE6';
};

function shapePath(shape, fill) {
  switch (shape) {
    case 'circle':
      return `<circle cx="60" cy="60" r="54" fill="${fill}"/>`;
    case 'square':
      return `<rect x="8" y="8" width="104" height="104" rx="14" fill="${fill}"/>`;
    case 'pill':
      return `<rect x="4" y="28" width="112" height="64" rx="32" fill="${fill}"/>`;
    case 'diamond':
      return `<path d="M60 4 116 60 60 116 4 60Z" fill="${fill}"/>`;
    case 'shield':
      return `<path d="M60 6 110 22v36c0 30-22 50-50 58C32 108 10 88 10 58V22Z" fill="${fill}"/>`;
    default: // 'tv': a set with rabbit ears
      return `<path d="M40 8 60 30 80 8" fill="none" stroke="${fill}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
        <rect x="6" y="30" width="108" height="80" rx="16" fill="${fill}"/>`;
  }
}

export function iconSvg(ch) {
  const num = Number(ch.num) || 0;
  const style = typeof ch.icon === 'object' && ch.icon ? ch.icon : {};
  const color = /^#[0-9a-f]{6}$/i.test(style.color || '') ? style.color : PALETTE[num % PALETTE.length];
  const shape = SHAPES.includes(style.shape) ? style.shape : SHAPES[num % SHAPES.length];
  const text = String(style.text || ch.call || ch.name || '?').toUpperCase().slice(0, 5);
  // Fit the letters: fewer letters, bigger type.
  const size = { 1: 64, 2: 52, 3: 40, 4: 31, 5: 25 }[text.length] || 25;
  const cy = shape === 'tv' ? 72 : shape === 'shield' ? 64 : 61;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" role="img" aria-label="${esc(ch.name || text)}">
  ${shapePath(shape, color)}
  <text x="60" y="${cy}" text-anchor="middle" dominant-baseline="central" font-family="Jost, Futura, 'Century Gothic', Arial, sans-serif" font-weight="700" font-size="${size}" letter-spacing="-0.5" fill="${ink(color)}">${esc(text)}</text>
</svg>`;
}
