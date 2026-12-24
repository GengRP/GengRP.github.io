/*
 * Heat word — a big word in flat ink that turns into a heat map of its own
 * shape around the pointer. Ported from React to a plain custom element and
 * made to fill its container.
 *
 * Based on "Heat word" from Bencho (https://bencho.dev/blocks/heat-word).
 * Copyright (c) 2026 Lorenzo Cabra. MIT License:
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/* rim (0) to core (1) — the heat-camera palette */
type Stops = [number, [number, number, number]][];
const NEON: Stops = [
  [0.0, [255, 150, 225]],
  [0.1, [255, 90, 190]],
  [0.2, [255, 50, 60]],
  [0.32, [255, 150, 40]],
  [0.42, [255, 228, 100]],
  [0.54, [120, 215, 255]],
  [0.68, [40, 120, 245]],
  [0.84, [12, 44, 150]],
  [1.0, [6, 18, 80]],
];
const FLOOR = 34;
const LUT = (() => {
  const t = new Uint8ClampedArray(256 * 4);
  for (let i = FLOOR; i < 256; i++) {
    const u = (i - FLOOR) / (255 - FLOOR);
    let k = 0;
    while (k < NEON.length - 2 && u > NEON[k + 1][0]) k++;
    const [u0, c0] = NEON[k];
    const [u1, c1] = NEON[k + 1];
    const f = clamp((u - u0) / (u1 - u0), 0, 1);
    for (let c = 0; c < 3; c++) t[i * 4 + c] = c0[c] + (c1[c] - c0[c]) * f;
    t[i * 4 + 3] = 255 * clamp((i - FLOOR) / 26, 0, 1);
  }
  return t;
})();

/* at rest the word is the page's ink, solid in the body, soft at the edge */
const REST = [29, 29, 31];
const REST_A = new Uint8ClampedArray(256);
for (let i = 0; i < 256; i++) REST_A[i] = 255 * clamp((i - 92) / 18, 0, 1);

const FONT = `-apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", Inter, system-ui, sans-serif`;

class HeatWord extends HTMLElement {
  private shown!: HTMLCanvasElement;
  private base = document.createElement('canvas');
  private work = document.createElement('canvas');
  private w = 0; // CSS px
  private h = 0;
  private ratio = 1;
  private px = 0.5; private py = 0.5; private tx = 0.5; private ty = 0.5;
  private power = 0; private want = 0; private grow = 0;
  private raf = 0;
  private ro?: ResizeObserver;
  private still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  connectedCallback() {
    this.shown = this.querySelector('canvas')!;
    this.ro = new ResizeObserver(() => this.build());
    document.fonts?.ready.then(() => {
      this.ro!.observe(this);
      this.grow = this.still ? 1 : 0;
      this.run();
    });
    const aim = (e: PointerEvent) => {
      const r = this.getBoundingClientRect();
      this.tx = (e.clientX - r.left) / r.width;
      this.ty = (e.clientY - r.top) / r.height;
    };
    this.addEventListener('pointerenter', (e) => { aim(e); this.px = this.tx; this.py = this.ty; this.want = 1; this.run(); });
    this.addEventListener('pointermove', (e) => { aim(e); this.want = 1; this.run(); });
    this.addEventListener('pointerleave', () => { this.want = 0; this.run(); });
    /* a finger has no hover: a touch lights the spot, then it cools */
    this.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') { this.want = 0; this.run(); } });
    this.addEventListener('pointercancel', () => { this.want = 0; this.run(); });
  }

  disconnectedCallback() { this.ro?.disconnect(); cancelAnimationFrame(this.raf); this.raf = 0; }

  private build() {
    const r = this.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.w = r.width; this.h = r.height;
    /* the paint reads every pixel each frame, so the density is capped */
    this.ratio = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(this.w * this.ratio), H = Math.round(this.h * this.ratio);
    for (const c of [this.base, this.work, this.shown]) { c.width = W; c.height = H; }
    this.field();
    this.paint();
  }

  /* the word, blurred, into a grey field: bright in the thick of a stroke.
     Drawn far off the canvas so only its shadow lands (Safari has no ctx.filter). */
  private field() {
    const g = this.base.getContext('2d')!;
    const W = this.base.width, H = this.base.height;
    const word = this.dataset.word || 'KOUHEI';
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowColor = 'transparent';
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    let size = H * 0.92;
    g.font = `700 ${size}px ${FONT}`;
    size = Math.min(size, size * ((W * 0.96) / g.measureText(word).width));
    g.font = `700 ${size}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const off = W * 3;
    g.shadowColor = '#fff';
    g.shadowBlur = Math.max(6, size * 0.06);
    g.shadowOffsetX = off;
    g.fillStyle = '#fff';
    g.fillText(word, W / 2 - off, H / 2 + size * 0.04);
    g.fillText(word, W / 2 - off, H / 2 + size * 0.04);
  }

  private paint() {
    const c = this.shown;
    const W = c.width, H = c.height;
    if (!W) return;
    const g = this.work.getContext('2d', { willReadFrequently: true })!;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    g.globalAlpha = this.grow;
    g.drawImage(this.base, 0, 0);
    g.globalAlpha = 1;
    /* the hand scales with the word, so it reads the same on a phone */
    const scale = H / 200;
    const cx = this.px * W, cy = this.py * H;
    if (this.power > 0.002) {
      /* the cursor cools the field: navy cores open into rings of colour */
      const rad = 95 * scale * this.ratio;
      const amt = this.power * 0.68;
      g.globalCompositeOperation = 'multiply';
      const cool = g.createRadialGradient(cx, cy, 0, cx, cy, rad);
      const v = (k: number) => Math.round(255 * (1 - amt * k));
      cool.addColorStop(0, `rgb(${v(1)},${v(1)},${v(1)})`);
      cool.addColorStop(0.45, `rgb(${v(0.6)},${v(0.6)},${v(0.6)})`);
      cool.addColorStop(1, 'rgb(255,255,255)');
      g.fillStyle = cool;
      g.fillRect(0, 0, W, H);
    }
    const src = g.getImageData(0, 0, W, H).data;
    const out = c.getContext('2d')!.createImageData(W, H);
    const d = out.data;
    const R = 140 * scale * this.ratio;
    const R2 = R * R;
    const on = this.power;
    for (let y = 0, i = 0; y < H; y++) {
      const dy2 = (y - cy) * (y - cy);
      for (let x = 0; x < W; x++, i += 4) {
        const f = src[i];
        const ga = REST_A[f];
        let m = 0;
        if (on > 0.002) {
          const q = ((x - cx) * (x - cx) + dy2) / R2;
          if (q < 1) { const t = 1 - q; m = on * t * t * (3 - 2 * t); }
        }
        if (m <= 0) {
          if (ga) { d[i] = REST[0]; d[i + 1] = REST[1]; d[i + 2] = REST[2]; d[i + 3] = ga; }
          continue;
        }
        const v = f * 4, k = 1 - m;
        d[i] = REST[0] * k + LUT[v] * m;
        d[i + 1] = REST[1] * k + LUT[v + 1] * m;
        d[i + 2] = REST[2] * k + LUT[v + 2] * m;
        d[i + 3] = ga * k + LUT[v + 3] * m;
      }
    }
    c.getContext('2d')!.putImageData(out, 0, 0);
  }

  /* the loop runs only while something is moving */
  private run() {
    if (this.raf) return;
    let prev = performance.now();
    const step = (t: number) => {
      const dt = Math.min(0.05, (t - prev) / 1000);
      prev = t;
      const k = 1 - Math.pow(0.002, dt);
      this.px += (this.tx - this.px) * k;
      this.py += (this.ty - this.py) * k;
      this.power += (this.want - this.power) * (1 - Math.pow(0.01, dt));
      this.grow = Math.min(1, this.grow + dt / 0.9);
      const done = this.grow >= 1 && Math.abs(this.want - this.power) < 0.004
        && Math.abs(this.tx - this.px) < 0.001 && Math.abs(this.ty - this.py) < 0.001;
      if (done && this.want === 0) this.power = 0;
      this.paint();
      this.raf = done ? 0 : requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }
}

customElements.define('heat-word', HeatWord);
