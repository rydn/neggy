import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ADJUSTMENTS,
  MAX_PIXELS,
  NEUTRAL_ADJUSTMENTS,
  applyLutRGBA,
  autoLevels,
  buildLut,
  fitSize,
  histogram,
  luminanceFromRGBA,
  orientedSize,
  remapHistogram,
  type Adjustments,
  type LumImage,
} from './negative'

const adj = (o: Partial<Adjustments> = {}): Adjustments => ({ ...DEFAULT_ADJUSTMENTS, ...o })
const total = (h: Uint32Array) => h.reduce((a, b) => a + b, 0)
const histOf = (pairs: Record<number, number>): Uint32Array => {
  const h = new Uint32Array(256)
  for (const [v, c] of Object.entries(pairs)) h[Number(v)] = c
  return h
}

describe('luminanceFromRGBA', () => {
  it('uses the exact rounded weights', () => {
    const rgba = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255]
    const lum = luminanceFromRGBA(rgba, 5, 1)
    expect(Array.from(lum.data)).toEqual([
      ((299 * 255 + 500) / 1000) | 0,
      ((587 * 255 + 500) / 1000) | 0,
      ((114 * 255 + 500) / 1000) | 0,
      255,
      0,
    ])
    expect(lum.width).toBe(5)
    expect(lum.height).toBe(1)
  })
  it('ignores alpha', () => {
    const a = luminanceFromRGBA([10, 20, 30, 0], 1, 1)
    const b = luminanceFromRGBA([10, 20, 30, 255], 1, 1)
    expect(a.data[0]).toBe(b.data[0])
  })
  it('handles Uint8ClampedArray input and zero size', () => {
    expect(luminanceFromRGBA(new Uint8ClampedArray([100, 100, 100, 255]), 1, 1).data[0]).toBe(100)
    expect(luminanceFromRGBA([], 0, 0).data.length).toBe(0)
  })
})

describe('fitSize', () => {
  it('never upscales', () => {
    expect(fitSize(100, 50)).toEqual({ width: 100, height: 50 })
    expect(fitSize(100, 50, 1600)).toEqual({ width: 100, height: 50 })
  })
  it('caps the long edge preserving aspect', () => {
    expect(fitSize(4000, 2000, 1600)).toEqual({ width: 1600, height: 800 })
    expect(fitSize(2000, 4000, 1600)).toEqual({ width: 800, height: 1600 })
  })
  it('caps total pixels', () => {
    const r = fitSize(8000, 6000)
    expect(r.width * r.height).toBeLessThanOrEqual(MAX_PIXELS)
    expect(r.width / r.height).toBeCloseTo(8000 / 6000, 2)
    const small = fitSize(1000, 1000, Infinity, 10000)
    expect(small.width * small.height).toBeLessThanOrEqual(10000)
  })
  it('uses the tighter of the two caps', () => {
    const r = fitSize(8000, 6000, 1600)
    expect(r).toEqual({ width: 1600, height: 1200 })
  })
  it('never returns less than 1px', () => {
    expect(fitSize(10000, 1, 100)).toEqual({ width: 100, height: 1 })
    expect(fitSize(1, 1, 0.1).width).toBeGreaterThanOrEqual(1)
  })
})

describe('orientedSize', () => {
  it('swaps for 90/270 only', () => {
    expect(orientedSize(30, 20, 0)).toEqual({ width: 30, height: 20 })
    expect(orientedSize(30, 20, 90)).toEqual({ width: 20, height: 30 })
    expect(orientedSize(30, 20, 180)).toEqual({ width: 30, height: 20 })
    expect(orientedSize(30, 20, 270)).toEqual({ width: 20, height: 30 })
  })
})

describe('histogram', () => {
  const bordered = (w: number, h: number, border: number, inner: number): LumImage => {
    const data = new Uint8Array(w * h).fill(inner)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (x < w * 0.1 || x >= w * 0.9 || y < h * 0.1 || y >= h * 0.9) data[y * w + x] = border
    return { width: w, height: h, data }
  }
  it('full counts every pixel', () => {
    const img = bordered(20, 20, 0, 128)
    const h = histogram(img, 'full')
    expect(total(h)).toBe(400)
    expect(h[0]).toBe(400 - 256)
    expect(h[128]).toBe(256)
  })
  it('defaults to full', () => {
    const img = bordered(20, 20, 0, 128)
    expect(Array.from(histogram(img))).toEqual(Array.from(histogram(img, 'full')))
  })
  it('center excludes the 10% border', () => {
    const img = bordered(20, 20, 0, 128)
    const h = histogram(img, 'center')
    expect(h[0]).toBe(0)
    expect(h[128]).toBe(16 * 16)
  })
  it('center never empty on tiny images', () => {
    const img: LumImage = { width: 1, height: 1, data: new Uint8Array([77]) }
    expect(histogram(img, 'center')[77]).toBe(1)
    const img2: LumImage = { width: 3, height: 2, data: new Uint8Array([1, 2, 3, 4, 5, 6]) }
    expect(total(histogram(img2, 'center'))).toBeGreaterThanOrEqual(1)
  })
  it('has 256 bins', () => {
    expect(histogram({ width: 1, height: 1, data: new Uint8Array([0]) }).length).toBe(256)
  })
})

describe('autoLevels', () => {
  it('empty histogram gives full range', () => {
    expect(autoLevels(new Uint32Array(256), false)).toEqual({ blackPoint: 0, whitePoint: 255 })
    expect(autoLevels(new Uint32Array(256), true)).toEqual({ blackPoint: 0, whitePoint: 255 })
  })
  it('finds bounds of a flat range', () => {
    const h = new Uint32Array(256)
    for (let v = 50; v <= 200; v++) h[v] = 10
    const r = autoLevels(h, false)
    expect(r.blackPoint).toBe(50)
    expect(r.whitePoint).toBe(200)
  })
  it('clips outlier percentiles', () => {
    // 1 pixel at 0 (0.05%) and 1 at 255, bulk 100..150
    const h = new Uint32Array(256)
    for (let v = 100; v <= 150; v++) h[v] = 100
    h[0] = 1
    h[255] = 1
    const r = autoLevels(h, false)
    expect(r.blackPoint).toBeGreaterThanOrEqual(100)
    expect(r.whitePoint).toBeLessThanOrEqual(150)
  })
  it('invert swaps and reflects the range', () => {
    const h = new Uint32Array(256)
    for (let v = 50; v <= 200; v++) h[v] = 10
    const r = autoLevels(h, true)
    expect(r).toEqual({ blackPoint: 255 - 200, whitePoint: 255 - 50 })
  })
  it('degenerate single-value gives a 1-step gap in range', () => {
    for (const v of [0, 1, 128, 254, 255]) {
      for (const invert of [false, true]) {
        const r = autoLevels(histOf({ [v]: 1000 }), invert)
        expect(r.whitePoint).toBeGreaterThan(r.blackPoint)
        expect(r.blackPoint).toBeGreaterThanOrEqual(0)
        expect(r.whitePoint).toBeLessThanOrEqual(255)
      }
    }
  })
  it('single-value non-invert keeps black at the value', () => {
    expect(autoLevels(histOf({ 100: 50 }), false)).toEqual({ blackPoint: 100, whitePoint: 101 })
  })
  it('respects custom clip fractions', () => {
    const h = histOf({ 10: 50, 20: 50 })
    const r = autoLevels(h, false, 0.1, 0.9)
    expect(r).toEqual({ blackPoint: 10, whitePoint: 20 })
  })
})

describe('buildLut', () => {
  it('NEUTRAL is the identity', () => {
    const lut = buildLut({ ...NEUTRAL_ADJUSTMENTS })
    expect(lut).toBeInstanceOf(Uint8Array)
    expect(lut.length).toBe(256)
    for (let v = 0; v < 256; v++) expect(lut[v]).toBe(v)
  })
  it('DEFAULT inverts (255 - v)', () => {
    const lut = buildLut({ ...DEFAULT_ADJUSTMENTS })
    for (let v = 0; v < 256; v++) expect(lut[v]).toBe(255 - v)
  })
  it('invert reverses the neutral LUT', () => {
    const a = buildLut(adj({ invert: false }))
    const b = buildLut(adj({ invert: true }))
    for (let v = 0; v < 256; v++) expect(b[v]).toBe(a[255 - v])
  })
  it('is monotonic for default-ish adjustments', () => {
    for (const invert of [false, true]) {
      for (const extra of [{}, { gamma: 0.5 }, { gamma: 2.2 }, { contrast: 0.6 }, { contrast: -0.6 }, { exposure: 1 }, { exposure: -1.5 }, { blackPoint: 30, whitePoint: 220 }]) {
        const lut = buildLut(adj({ invert, ...extra }))
        for (let v = 1; v < 256; v++) {
          if (invert) expect(lut[v]!).toBeLessThanOrEqual(lut[v - 1]!)
          else expect(lut[v]!).toBeGreaterThanOrEqual(lut[v - 1]!)
        }
      }
    }
  })
  it('white <= black does not produce NaN or throw', () => {
    for (const [b, w] of [[100, 100], [200, 50], [254, 1]] as const) {
      const lut = buildLut(adj({ invert: false, blackPoint: b, whitePoint: w }))
      expect(lut.length).toBe(256)
      for (const x of lut) {
        expect(Number.isFinite(x)).toBe(true)
        expect(x).toBeGreaterThanOrEqual(0)
        expect(x).toBeLessThanOrEqual(255)
      }
      expect(lut[0]).toBe(0)
      expect(lut[255]).toBe(255)
    }
  })
  it('black/white points clip and stretch', () => {
    const lut = buildLut(adj({ invert: false, blackPoint: 50, whitePoint: 150 }))
    expect(lut[50]).toBe(0)
    expect(lut[10]).toBe(0)
    expect(lut[150]).toBe(255)
    expect(lut[250]).toBe(255)
    expect(lut[100]).toBe(128)
  })
  it('gamma > 1 brightens mids, < 1 darkens', () => {
    const base = buildLut(adj({ invert: false }))[128]!
    expect(buildLut(adj({ invert: false, gamma: 2 }))[128]).toBeGreaterThan(base)
    expect(buildLut(adj({ invert: false, gamma: 0.5 }))[128]).toBeLessThan(base)
  })
  it('contrast steepens (positive) or flattens (negative) around mid', () => {
    const n = buildLut(adj({ invert: false }))
    const hi = buildLut(adj({ invert: false, contrast: 0.5 }))
    const lo = buildLut(adj({ invert: false, contrast: -0.5 }))
    expect(hi[64]!).toBeLessThan(n[64]!)
    expect(hi[192]!).toBeGreaterThan(n[192]!)
    expect(lo[64]!).toBeGreaterThan(n[64]!)
    expect(lo[192]!).toBeLessThan(n[192]!)
  })
  it('exposure brightens (positive) or darkens (negative)', () => {
    const n = buildLut(adj({ invert: false }))[100]!
    expect(buildLut(adj({ invert: false, exposure: 1 }))[100]).toBeGreaterThan(n)
    expect(buildLut(adj({ invert: false, exposure: -1 }))[100]).toBeLessThan(n)
    expect(buildLut(adj({ invert: false, exposure: 1 }))[100]).toBe(200)
  })
  it('output is always clamped 0..255 under extreme values', () => {
    for (const e of [-2, 2]) for (const c of [-1, 1]) for (const g of [0.2, 3]) {
      const lut = buildLut(adj({ exposure: e, contrast: c, gamma: g, blackPoint: 10, whitePoint: 240 }))
      for (const x of lut) {
        expect(Number.isInteger(x)).toBe(true)
        expect(x).toBeGreaterThanOrEqual(0)
        expect(x).toBeLessThanOrEqual(255)
      }
    }
  })
})

describe('remapHistogram', () => {
  it('preserves total count', () => {
    const h = new Uint32Array(256)
    for (let v = 0; v < 256; v++) h[v] = (v * 7) % 13
    for (const a of [DEFAULT_ADJUSTMENTS, NEUTRAL_ADJUSTMENTS, adj({ blackPoint: 80, whitePoint: 120 }), adj({ contrast: 1 })]) {
      expect(total(remapHistogram(h, buildLut(a)))).toBe(total(h))
    }
  })
  it('identity LUT returns an equal copy', () => {
    const h = histOf({ 3: 4, 200: 9 })
    const out = remapHistogram(h, buildLut({ ...NEUTRAL_ADJUSTMENTS }))
    expect(Array.from(out)).toEqual(Array.from(h))
    expect(out).not.toBe(h)
  })
  it('invert mirrors the histogram', () => {
    const out = remapHistogram(histOf({ 10: 5 }), buildLut({ ...DEFAULT_ADJUSTMENTS }))
    expect(out[245]).toBe(5)
    expect(total(out)).toBe(5)
  })
  it('merges bins collapsed by clipping', () => {
    const out = remapHistogram(histOf({ 10: 2, 20: 3 }), buildLut(adj({ invert: false, blackPoint: 50 })))
    expect(out[0]).toBe(5)
  })
})

describe('applyLutRGBA', () => {
  it('equals lut[luminanceFromRGBA] and forces alpha 255', () => {
    let s = 12345
    const rnd = (): number => ((s = (s * 1664525 + 1013904223) >>> 0) >>> 24)
    const n = 4096
    const rgba = new Uint8ClampedArray(n * 4)
    for (let i = 0; i < rgba.length; i++) rgba[i] = rnd()
    const lut = buildLut(adj({ gamma: 1.4, contrast: 0.3 }))
    const lum = luminanceFromRGBA(rgba, n, 1)
    const out = new Uint8ClampedArray(rgba)
    applyLutRGBA(out, lut)
    for (let i = 0; i < n; i++) {
      const v = lut[lum.data[i]!]!
      expect([out[i * 4], out[i * 4 + 1], out[i * 4 + 2], out[i * 4 + 3]]).toEqual([v, v, v, 255])
    }
  })
})
