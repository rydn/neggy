// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { unzipSync } from 'fflate'

vi.mock('./image', () => ({
  loadImageFile: vi.fn(async (file: File) => {
    if (file.name.startsWith('bad')) throw new Error('decode failed')
    return { bitmap: {}, width: 4, height: 4, name: file.name, dispose: vi.fn() }
  }),
}))

vi.mock('./negative', async (orig) => {
  const actual = await orig<typeof import('./negative')>()
  return {
    ...actual,
    renderPositive: vi.fn(() => ({ width: 1, height: 1 })),
    canvasToBlob: vi.fn(async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' })),
    releaseCanvas: vi.fn(),
  }
})

import {
  DEFAULT_BATCH_SETTINGS,
  SHARE_CHUNK,
  ZipBuilder,
  baseResult,
  batchFileName,
  chunk,
  cloneSettings,
  diffOverride,
  effectiveResult,
  renderBatch,
  rollLevels,
  settingsFromResult,
  sumHistograms,
} from './batch'
import type { BatchSettings, EditorResult, FrameData, RenderJob } from './batch'
import { autoLevels } from './negative'

function hist(fill: (v: number) => number): Uint32Array {
  const h = new Uint32Array(256)
  for (let v = 0; v < 256; v++) h[v] = fill(v)
  return h
}
// Mass concentrated in [lo, hi] (inclusive).
const band = (lo: number, hi: number): Uint32Array => hist((v) => (v >= lo && v <= hi ? 100 : 0))

const settings = (over: Partial<BatchSettings> = {}): BatchSettings => ({
  ...cloneSettings(DEFAULT_BATCH_SETTINGS),
  ...over,
})
const frame = (h: Uint32Array, override: FrameData['override'] = null): FrameData => ({ hist: h, override })

describe('sumHistograms / rollLevels', () => {
  it('sums bin by bin and returns a fresh array', () => {
    const a = band(0, 9)
    const b = band(5, 14)
    const s = sumHistograms([a, b])
    expect(s[0]).toBe(100)
    expect(s[7]).toBe(200)
    expect(s[14]).toBe(100)
    expect(s[15]).toBe(0)
    expect(a[7]).toBe(100)
  })
  it('empty list sums to zeros', () => {
    expect(Array.from(sumHistograms([]))).toEqual(new Array(256).fill(0))
  })
  it('rollLevels is autoLevels of the sum, and full range when empty', () => {
    const hs = [band(20, 100), band(60, 180)]
    expect(rollLevels(hs, true)).toEqual(autoLevels(sumHistograms(hs), true))
    expect(rollLevels(hs, false)).toEqual(autoLevels(sumHistograms(hs), false))
    expect(rollLevels([], true)).toEqual({ blackPoint: 0, whitePoint: 255 })
  })
})

describe('baseResult / effectiveResult', () => {
  const h1 = band(20, 100)
  const h2 = band(100, 220)
  const roll = rollLevels([h1, h2], true)

  it('perFrameAuto uses each frame own auto levels', () => {
    const s = settings({ perFrameAuto: true })
    expect(baseResult(frame(h1), s, roll).adjustments).toMatchObject(autoLevels(h1, true))
    expect(baseResult(frame(h2), s, roll).adjustments).toMatchObject(autoLevels(h2, true))
  })
  it('perFrameAuto ignores explicit settings.levels', () => {
    const s = settings({ perFrameAuto: true, levels: { blackPoint: 10, whitePoint: 20 } })
    expect(baseResult(frame(h1), s, roll).adjustments).toMatchObject(autoLevels(h1, true))
  })
  it('perFrameAuto off + null levels uses roll levels for every frame', () => {
    const s = settings({ perFrameAuto: false, levels: null })
    for (const h of [h1, h2]) {
      const a = baseResult(frame(h), s, roll).adjustments
      expect({ blackPoint: a.blackPoint, whitePoint: a.whitePoint }).toEqual(roll)
    }
  })
  it('perFrameAuto off + explicit levels uses them', () => {
    const s = settings({ perFrameAuto: false, levels: { blackPoint: 12, whitePoint: 200 } })
    const a = baseResult(frame(h1), s, roll).adjustments
    expect(a.blackPoint).toBe(12)
    expect(a.whitePoint).toBe(200)
  })
  it('copies shared adjustments and orientation (no aliasing)', () => {
    const s = settings({ gamma: 1.4, contrast: 0.2, exposure: -0.3, invert: false, orientation: { rotation: 90, flipH: true } })
    const r = baseResult(frame(h1), s, roll)
    expect(r.adjustments).toMatchObject({ gamma: 1.4, contrast: 0.2, exposure: -0.3, invert: false })
    expect(r.orientation).toEqual({ rotation: 90, flipH: true })
    expect(r.orientation).not.toBe(s.orientation)
  })
  it('effectiveResult without override equals base', () => {
    const s = settings()
    expect(effectiveResult(frame(h1), s, roll)).toEqual(baseResult(frame(h1), s, roll))
  })
  it('override fields win; untouched fields follow shared settings', () => {
    const f = frame(h1, { gamma: 2, blackPoint: 5 })
    const s = settings({ contrast: 0.5, exposure: 0.1 })
    const r = effectiveResult(f, s, roll).adjustments
    expect(r.gamma).toBe(2)
    expect(r.blackPoint).toBe(5)
    expect(r.whitePoint).toBe(autoLevels(h1, true).whitePoint)
    expect(r.contrast).toBe(0.5)
    expect(r.exposure).toBe(0.1)
    // later shared change still reaches untouched fields
    expect(effectiveResult(f, settings({ contrast: -0.4 }), roll).adjustments.contrast).toBe(-0.4)
  })
  it('override orientation replaces shared orientation', () => {
    const f = frame(h1, { orientation: { rotation: 180, flipH: false } })
    const r = effectiveResult(f, settings({ orientation: { rotation: 90, flipH: true } }), roll)
    expect(r.orientation).toEqual({ rotation: 180, flipH: false })
  })
  it('override.invert without levels recomputes auto with that invert (perFrameAuto)', () => {
    const f = frame(h1, { invert: false })
    const a = effectiveResult(f, settings({ invert: true, perFrameAuto: true }), roll).adjustments
    expect(a.invert).toBe(false)
    expect(a).toMatchObject(autoLevels(h1, false))
  })
  it('override.invert with explicit levels keeps them', () => {
    const f = frame(h1, { invert: false, blackPoint: 3, whitePoint: 250 })
    const a = effectiveResult(f, settings({ perFrameAuto: true }), roll).adjustments
    expect(a).toMatchObject({ invert: false, blackPoint: 3, whitePoint: 250 })
  })
  it('deviation 4: roll levels are mirrored when override.invert differs (perFrameAuto off, levels null)', () => {
    const f = frame(h1, { invert: false })
    const a = effectiveResult(f, settings({ invert: true, perFrameAuto: false, levels: null }), roll).adjustments
    expect(a.blackPoint).toBe(255 - roll.whitePoint)
    expect(a.whitePoint).toBe(255 - roll.blackPoint)
  })
  it('deviation 4: no mirroring when override.invert equals shared invert', () => {
    const f = frame(h1, { invert: true })
    const a = effectiveResult(f, settings({ invert: true, perFrameAuto: false, levels: null }), roll).adjustments
    expect({ blackPoint: a.blackPoint, whitePoint: a.whitePoint }).toEqual(roll)
  })
  it('explicit settings.levels are not mirrored on override.invert', () => {
    const f = frame(h1, { invert: false })
    const s = settings({ invert: true, perFrameAuto: false, levels: { blackPoint: 10, whitePoint: 200 } })
    const a = effectiveResult(f, s, roll).adjustments
    expect(a).toMatchObject({ blackPoint: 10, whitePoint: 200 })
  })
})

describe('diffOverride', () => {
  const h = band(30, 200)
  const roll = rollLevels([h], true)
  const base = baseResult(frame(h), settings(), roll)
  const clone = (r: EditorResult): EditorResult => ({ adjustments: { ...r.adjustments }, orientation: { ...r.orientation } })

  it('null when identical', () => {
    expect(diffOverride(base, clone(base))).toBeNull()
  })
  it('ignores differences within tolerance', () => {
    const e = clone(base)
    e.adjustments.gamma += 1e-8
    expect(diffOverride(base, e)).toBeNull()
  })
  it('keeps only differing fields', () => {
    const e = clone(base)
    e.adjustments.gamma = 1.5
    e.adjustments.whitePoint = base.adjustments.whitePoint - 7
    expect(diffOverride(base, e)).toEqual({ gamma: 1.5, whitePoint: base.adjustments.whitePoint - 7 })
  })
  it('orientation compared as a whole', () => {
    const e = clone(base)
    e.orientation = { rotation: 90, flipH: base.orientation.flipH }
    expect(diffOverride(base, e)).toEqual({ orientation: { rotation: 90, flipH: base.orientation.flipH } })
    const e2 = clone(base)
    e2.orientation = { rotation: base.orientation.rotation, flipH: !base.orientation.flipH }
    expect(diffOverride(base, e2)?.orientation).toEqual(e2.orientation)
  })
  it('invert difference is recorded', () => {
    const e = clone(base)
    e.adjustments.invert = false
    expect(diffOverride(base, e)).toEqual({ invert: false })
  })
  it('round-trips with effectiveResult', () => {
    const edited: EditorResult = {
      adjustments: { invert: true, blackPoint: 11, whitePoint: 222, gamma: 1.3, contrast: 0.4, exposure: -0.2 },
      orientation: { rotation: 270, flipH: true },
    }
    const ov = diffOverride(base, edited)
    expect(effectiveResult(frame(h, ov), settings(), roll)).toEqual(edited)
  })
  it('round-trip incl. invert flip under perFrameAuto', () => {
    const s = settings()
    const b = baseResult(frame(h), s, roll)
    const lv = autoLevels(h, false)
    const edited: EditorResult = {
      adjustments: { ...b.adjustments, invert: false, ...lv },
      orientation: { ...b.orientation },
    }
    const ov = diffOverride(b, edited)
    expect(effectiveResult(frame(h, ov), s, roll)).toEqual(edited)
  })
})

describe('settingsFromResult (apply to all)', () => {
  const edited: EditorResult = {
    adjustments: { invert: false, blackPoint: 17, whitePoint: 230, gamma: 1.2, contrast: 0.3, exposure: 0.1 },
    orientation: { rotation: 90, flipH: true },
  }
  it('copies shared fields; perFrameAuto stays and levels untouched when on', () => {
    const s = settings({ perFrameAuto: true, levels: null })
    const n = settingsFromResult(s, edited)
    expect(n).toMatchObject({ invert: false, gamma: 1.2, contrast: 0.3, exposure: 0.1, perFrameAuto: true, levels: null })
    expect(n.orientation).toEqual({ rotation: 90, flipH: true })
  })
  it('copies levels when perFrameAuto is off', () => {
    const n = settingsFromResult(settings({ perFrameAuto: false }), edited)
    expect(n.levels).toEqual({ blackPoint: 17, whitePoint: 230 })
    expect(n.perFrameAuto).toBe(false)
  })
  it('does not mutate input or alias the edited orientation', () => {
    const s = settings()
    const before = JSON.stringify(s)
    const n = settingsFromResult(s, edited)
    expect(JSON.stringify(s)).toBe(before)
    expect(n.orientation).not.toBe(edited.orientation)
  })
  it('after apply, the edited frame keeps only its own per-frame levels', () => {
    const h = band(40, 180)
    const roll = rollLevels([h], true)
    const s = settings({ perFrameAuto: true })
    const n = settingsFromResult(s, edited)
    const ov = diffOverride(baseResult(frame(h), n, roll), edited)
    expect(ov).toEqual({ blackPoint: 17, whitePoint: 230 })
    expect(effectiveResult(frame(h, ov), n, roll)).toEqual(edited)
  })
})

describe('DEFAULT_BATCH_SETTINGS / cloneSettings', () => {
  it('clone deep-copies orientation and levels', () => {
    const s = settings({ levels: { blackPoint: 1, whitePoint: 2 } })
    const c = cloneSettings(s)
    c.levels!.blackPoint = 99
    c.orientation.rotation = 180
    expect(s.levels!.blackPoint).toBe(1)
    expect(s.orientation.rotation).toBe(0)
  })
})

describe('batchFileName', () => {
  it('pads to 3 digits', () => {
    expect(batchFileName('s', 0, 1)).toBe('s-001.jpg')
    expect(batchFileName('s', 8, 36)).toBe('s-009.jpg')
    expect(batchFileName('s', 998, 999)).toBe('s-999.jpg')
  })
  it('widens beyond 999 frames, consistently for every index', () => {
    expect(batchFileName('s', 0, 1000)).toBe('s-0001.jpg')
    expect(batchFileName('s', 999, 1000)).toBe('s-1000.jpg')
    expect(batchFileName('s', 0, 10000)).toBe('s-00001.jpg')
  })
  it('sorts lexicographically in order', () => {
    const names = Array.from({ length: 1200 }, (_, i) => batchFileName('x', i, 1200))
    expect([...names].sort()).toEqual(names)
    expect(new Set(names).size).toBe(1200)
  })
})

describe('chunk', () => {
  it('empty input gives no chunks', () => {
    expect(chunk([], SHARE_CHUNK)).toEqual([])
  })
  it('SHARE_CHUNK boundaries', () => {
    const mk = (n: number): number[] => Array.from({ length: n }, (_, i) => i)
    expect(chunk(mk(SHARE_CHUNK - 1), SHARE_CHUNK).map((c) => c.length)).toEqual([9])
    expect(chunk(mk(SHARE_CHUNK), SHARE_CHUNK).map((c) => c.length)).toEqual([10])
    expect(chunk(mk(SHARE_CHUNK + 1), SHARE_CHUNK).map((c) => c.length)).toEqual([10, 1])
    expect(chunk(mk(25), SHARE_CHUNK).map((c) => c.length)).toEqual([10, 10, 5])
  })
  it('preserves order and does not mutate', () => {
    const src = [1, 2, 3, 4, 5]
    expect(chunk(src, 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(src).toEqual([1, 2, 3, 4, 5])
  })
})

describe('ZipBuilder', () => {
  const bytes = (n: number, seed: number): Uint8Array => {
    const a = new Uint8Array(n)
    let x = seed
    for (let i = 0; i < n; i++) {
      x = (x * 1664525 + 1013904223) >>> 0
      a[i] = x >>> 24
    }
    return a
  }
  it('round-trips names and bytes', async () => {
    const z = new ZipBuilder()
    const files = { 'a-001.jpg': bytes(1000, 1), 'a-002.jpg': bytes(5000, 2), 'a-003.jpg': new Uint8Array(0) }
    for (const [n, d] of Object.entries(files)) z.add(n, d)
    const blob = z.finish()
    expect(blob.type).toBe('application/zip')
    const buf = new Uint8Array(await blob.arrayBuffer())
    expect(Array.from(buf.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04])
    const out = unzipSync(buf)
    expect(Object.keys(out)).toEqual(Object.keys(files))
    for (const [n, d] of Object.entries(files)) expect(Array.from(out[n]!)).toEqual(Array.from(d))
  })
  it('stores (method 0) rather than deflating', async () => {
    const z = new ZipBuilder()
    const data = new Uint8Array(20000) // highly compressible
    z.add('zeros.bin', data)
    const buf = new Uint8Array(await z.finish().arrayBuffer())
    const dv = new DataView(buf.buffer)
    expect(dv.getUint16(8, true)).toBe(0) // local header compression method
    expect(buf.length).toBeGreaterThan(data.length)
  })
  it('empty zip is still valid', async () => {
    const buf = new Uint8Array(await new ZipBuilder().finish().arrayBuffer())
    expect(Object.keys(unzipSync(buf))).toEqual([])
  })
})

describe('renderBatch orchestration (main engine, mocked decode/render)', () => {
  const lut = new Uint8Array(256)
  const job = (name: string): RenderJob => ({
    id: name,
    name,
    file: new File([new Uint8Array([1])], name, { type: 'image/jpeg' }),
    lut,
    orientation: { rotation: 0, flipH: false },
  })
  beforeEach(() => vi.clearAllMocks())

  it('renders in order with progress counts', async () => {
    const seen: [string, number, number][] = []
    const res = await renderBatch([job('a.jpg'), job('b.jpg'), job('c.jpg')], {
      engine: 'main',
      onOutput: (o, d, t) => void seen.push([o.name, d, t]),
    })
    expect(res).toEqual({ engine: 'main', failed: [] })
    expect(seen).toEqual([['a.jpg', 1, 3], ['b.jpg', 2, 3], ['c.jpg', 3, 3]])
  })
  it('output bytes come from the encoded blob', async () => {
    let data: Uint8Array | undefined
    await renderBatch([job('a.jpg')], { engine: 'main', onOutput: (o) => void (data = o.data) })
    expect(Array.from(data!)).toEqual([1, 2, 3])
  })
  it('failures continue the batch and count toward done (deviation 1)', async () => {
    const out: [string, number][] = []
    const fails: [string, number, number][] = []
    const res = await renderBatch([job('a.jpg'), job('bad.jpg'), job('c.jpg')], {
      engine: 'main',
      onOutput: (o, d) => void out.push([o.name, d]),
      onFailure: (f, d, t) => void fails.push([f.name, d, t]),
    })
    expect(out).toEqual([['a.jpg', 1], ['c.jpg', 3]])
    expect(fails).toEqual([['bad.jpg', 2, 3]])
    expect(res.failed).toHaveLength(1)
    expect(res.failed[0]).toMatchObject({ id: 'bad.jpg', message: 'decode failed' })
  })
  it('an onOutput error is recorded as a failure, batch continues', async () => {
    const res = await renderBatch([job('a.jpg'), job('b.jpg')], {
      engine: 'main',
      onOutput: (o) => {
        if (o.name === 'a.jpg') throw new Error('sink full')
      },
    })
    expect(res.failed.map((f) => f.message)).toEqual(['sink full'])
  })
  it('awaits async onOutput before the next job', async () => {
    const order: string[] = []
    await renderBatch([job('a.jpg'), job('b.jpg')], {
      engine: 'main',
      onOutput: async (o) => {
        order.push(`start ${o.name}`)
        await new Promise((r) => setTimeout(r, 15))
        order.push(`end ${o.name}`)
      },
    })
    expect(order).toEqual(['start a.jpg', 'end a.jpg', 'start b.jpg', 'end b.jpg'])
  })
  it('empty job list resolves immediately', async () => {
    const onOutput = vi.fn()
    expect(await renderBatch([], { engine: 'main', onOutput })).toEqual({ engine: 'main', failed: [] })
    expect(onOutput).not.toHaveBeenCalled()
  })
  it('already-aborted signal rejects with AbortError and renders nothing', async () => {
    const ac = new AbortController()
    ac.abort()
    const onOutput = vi.fn()
    await expect(renderBatch([job('a.jpg')], { engine: 'main', signal: ac.signal, onOutput })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(onOutput).not.toHaveBeenCalled()
  })
  it('cancel mid-batch stops further items and rejects', async () => {
    const ac = new AbortController()
    const names: string[] = []
    const p = renderBatch([job('a.jpg'), job('b.jpg'), job('c.jpg')], {
      engine: 'main',
      signal: ac.signal,
      onOutput: (o) => {
        names.push(o.name)
        if (o.name === 'a.jpg') ac.abort()
      },
    })
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    expect(names).toEqual(['a.jpg'])
  })
  it('onEngine fires with main when forced, and falls back when no Worker exists', async () => {
    for (const engine of ['main', 'worker', 'auto'] as const) {
      const engines: string[] = []
      const res = await renderBatch([job('a.jpg')], {
        engine,
        onEngine: (e) => void engines.push(e),
        onOutput: () => {},
      })
      expect(engines).toEqual(['main'])
      expect(res.engine).toBe('main')
    }
  })
})
