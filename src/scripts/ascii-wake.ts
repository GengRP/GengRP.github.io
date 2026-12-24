/*
 * ASCII wake — a halftone field of ink dots that the pointer drags a wake
 * through: under the hand the dots thicken into characters (. : - = + * # % @)
 * and along the path they cool back to dots. A press sends a ring out.
 * Ported from React to a plain custom element; the cube became a field that
 * fills its container, so it can sit behind other content.
 *
 * Based on "ASCII wake" from Bencho (https://bencho.dev/blocks/ascii-wake).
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
const RAMP = [' ', '.', ':', '-', '=', '+', '*', '#', '%', '@'];
const MONO = `ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace`;
const COLD = 0.04;
const RING_S = 2.2;
const SIZE = 11; // px per character
const TRAIL = 1.2; // s for the wake to cool
const PULL = 0.4; // how far glyphs lean toward the hand

function hash(k: number, n: number) {
  let h = (k * 374761393 + n * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

class AsciiWake extends HTMLElement {
  private cv!: HTMLCanvasElement;
  private host!: HTMLElement; // the element whose pointer moves we follow
  private W = 0; private H = 0; private ratio = 1;
  private cols = 0; private rows = 0; private cw = 0; private ch = 0; private ox = 0; private oy = 0;
  private heat = new Float32Array(0);
  private mask = new Float32Array(0);
  private hx = -999; private hy = -999; private lx = NaN; private ly = NaN;
  private near = 0; private inside = false;
  private rings: { x: number; y: number; t: number }[] = [];
  private deal = 0; private tick = 0; private raf = 0;
  private ro?: ResizeObserver;
  private still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  connectedCallback() {
    this.cv = this.querySelector('canvas')!;
    this.host = (this.dataset.host && this.closest<HTMLElement>(this.dataset.host)) || this;
    this.ro = new ResizeObserver(() => { this.build(); this.paint(); });
    this.ro.observe(this);
    const h = this.host;
    h.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { this.lx = NaN; this.move(e); } });
    h.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') this.move(e); });
    h.addEventListener('pointerleave', () => { this.inside = false; this.lx = NaN; this.run(); });
    h.addEventListener('pointerdown', (e) => {
      if (this.still) return;
      const { x, y } = this.where(e);
      this.rings.push({ x, y, t: 0 });
      this.run();
    });
  }

  disconnectedCallback() { this.ro?.disconnect(); cancelAnimationFrame(this.raf); this.raf = 0; }

  /* the field's density, 0..1: fullest along a soft diagonal band, thinning
     toward the corners, so the dots read as a halftone rather than wallpaper */
  private density(x: number, y: number) {
    const u = x / this.W, v = y / this.H;
    const band = Math.exp(-(((u - v * 0.6 - 0.2) / 0.42) ** 2));
    const edge = Math.min(u, 1 - u, v, 1 - v) * 4;
    return clamp(0.3 + 0.7 * band, 0, 1) * clamp(edge, 0.15, 1);
  }

  private build() {
    const r = this.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.W = r.width; this.H = r.height;
    this.ratio = Math.min(2, window.devicePixelRatio || 1);
    this.cv.width = Math.round(this.W * this.ratio);
    this.cv.height = Math.round(this.H * this.ratio);
    this.ch = SIZE * 0.82;
    this.cw = SIZE * 0.62 * 1.15; // a little looser than the original: it sits behind text
    this.ch *= 1.15;
    this.cols = Math.floor(this.W / this.cw - 0.5);
    this.rows = Math.floor(this.H / this.ch);
    this.heat = new Float32Array(this.cols * this.rows);
    this.mask = new Float32Array(this.cols * this.rows);
    this.ox = (this.W - this.cols * this.cw) / 2;
    this.oy = (this.H - this.rows * this.ch) / 2;
    for (let j = 0; j < this.rows; j++)
      for (let i = 0; i < this.cols; i++)
        this.mask[j * this.cols + i] = this.density(this.ox + (i + 0.5 + (j & 1) * 0.5) * this.cw, this.oy + (j + 0.5) * this.ch);
  }

  private radius() { return 56; }

  private stamp(x: number, y: number, rad: number, amt: number) {
    x -= this.ox; y -= this.oy;
    const c0 = Math.max(0, Math.floor((x - rad) / this.cw)), c1 = Math.min(this.cols - 1, Math.ceil((x + rad) / this.cw));
    const r0 = Math.max(0, Math.floor((y - rad) / this.ch)), r1 = Math.min(this.rows - 1, Math.ceil((y + rad) / this.ch));
    const R2 = rad * rad;
    for (let j = r0; j <= r1; j++) {
      const dy = (j + 0.5) * this.ch - y;
      for (let i = c0; i <= c1; i++) {
        const dx = (i + 0.5) * this.cw - x;
        const q = (dx * dx + dy * dy) / R2;
        if (q >= 1) continue;
        const t = 1 - q, k = j * this.cols + i;
        this.heat[k] = Math.min(1, this.heat[k] + amt * t * t);
      }
    }
  }

  private paint() {
    if (!this.cols) return;
    const g = this.cv.getContext('2d')!;
    g.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    g.clearRect(0, 0, this.W, this.H);
    g.fillStyle = getComputedStyle(this.cv).color;
    g.font = `500 ${SIZE}px ${MONO}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const dot = Math.min(this.cw, this.ch) * 0.3;
    const top = RAMP.length - 1;
    const lean = PULL * this.near;
    const rad = this.radius(), R2 = rad * rad, far2 = (rad * 2) ** 2;
    const rings = this.rings.map((r) => {
      const p = r.t / RING_S, e = 1 - Math.pow(1 - p, 3);
      return { x: r.x, y: r.y, R: 8 + e * 420, amp: 0.6 * (1 - p) * (1 - p) * Math.min(1, p * 6) };
    });
    for (let j = 0; j < this.rows; j++) {
      const y = this.oy + (j + 0.5) * this.ch;
      for (let i = 0; i < this.cols; i++) {
        const k = j * this.cols + i, m = this.mask[k];
        if (m <= 0) continue;
        const cx = this.ox + (i + 0.5 + (j & 1) * 0.5) * this.cw;
        let h = this.heat[k];
        if (this.near > 0.002) {
          const q = ((cx - this.hx) ** 2 + (y - this.hy) ** 2) / R2;
          if (q < 1) h = Math.max(h, 0.95 * this.near * (1 - q) * (1 - q));
        }
        for (const r of rings) {
          const d = (Math.hypot(cx - r.x, y - r.y) - r.R) / 24;
          if (d > -2.5 && d < 2.5) h += r.amp * Math.exp(-d * d);
        }
        h *= 0.55 + 0.45 * m;
        let u = Math.min(1, h) * top + 0.5;
        if (h > COLD) u += (hash(k, this.deal) - 0.5) * 1.6 * Math.min(1, h * 2);
        const idx = clamp(Math.floor(u), 1, top);
        let x = cx, yy = y;
        if (lean > 0.002) {
          const dx = this.hx - x, dy = this.hy - yy, d2 = dx * dx + dy * dy;
          if (d2 < far2) {
            const f = 1 - d2 / far2, d = Math.sqrt(d2) || 1;
            const mv = Math.min(d * 0.6, 14 * lean * f * f);
            x += (dx / d) * mv; yy += (dy / d) * mv;
          }
        }
        if (h <= COLD || idx === 1) {
          g.beginPath();
          g.arc(x, yy, Math.max(0.45, dot * Math.sqrt(m)), 0, Math.PI * 2);
          g.fill();
          continue;
        }
        g.fillText(RAMP[idx], x, yy);
      }
    }
  }

  private run() {
    if (this.raf) return;
    let prev = performance.now();
    const step = (t: number) => {
      const dt = Math.min(0.05, (t - prev) / 1000);
      prev = t;
      const keep = Math.exp((-dt * 3) / TRAIL);
      let warm = 0;
      for (let k = 0; k < this.heat.length; k++) {
        const h = this.heat[k] * keep;
        this.heat[k] = h < 0.003 ? 0 : h;
        if (h > warm) warm = h;
      }
      this.rings = this.rings.filter((r) => (r.t += dt) < RING_S);
      this.near += ((this.inside ? 1 : 0) - this.near) * (1 - Math.pow(0.004, dt));
      this.tick += dt;
      if (this.tick > 0.07 && !this.still) { this.tick = 0; this.deal++; }
      this.paint();
      const done = warm === 0 && !this.rings.length && Math.abs((this.inside ? 1 : 0) - this.near) < 0.004;
      this.raf = done ? 0 : requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  private where(e: PointerEvent) {
    const r = this.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /* stamp along the whole line since the last event, so a flick is one stroke */
  private move(e: PointerEvent) {
    const { x, y } = this.where(e);
    const rad = this.radius();
    if (Number.isNaN(this.lx)) { this.lx = x; this.ly = y; }
    const n = Math.max(1, Math.ceil(Math.hypot(x - this.lx, y - this.ly) / (rad / 3)));
    for (let k = 1; k <= n; k++) {
      const f = k / n;
      this.stamp(this.lx + (x - this.lx) * f, this.ly + (y - this.ly) * f, rad, 0.5);
    }
    this.lx = x; this.ly = y; this.hx = x; this.hy = y;
    this.inside = true;
    this.run();
  }
}

customElements.define('ascii-wake', AsciiWake);
