import { Zip, ZipPassThrough } from 'fflate'
import type { SourceImage } from './image'
import { loadImageFile } from './image'
import type { Adjustments, LumImage, Orientation } from './negative'
import {
  DEFAULT_ORIENTATION,
  MAX_PIXELS,
  PREVIEW_EDGE,
  autoLevels,
  canvasToBlob,
  histogram,
  releaseCanvas,
  renderPositive,
  toLuminance,
} from './negative'
import type { AnyCanvas, CanvasFactory } from './negative'
import type { WorkerRenderRequest, WorkerResponse } from './batch.worker'

// ---- Constants ----

export const THUMB_EDGE = 320
export const EXPORT_QUALITY = 0.92
export const CAPTURE_QUALITY = 0.95
export const SHARE_CHUNK = 10
export const ROLL_MAX_PENDING = 2
export const WORKER_READY_TIMEOUT_MS = 4000

// ---- Settings model (pure) ----

export interface Levels {
  blackPoint: number
  whitePoint: number
}

export interface BatchSettings {
  invert: boolean
  gamma: number
  contrast: number
  exposure: number
  orientation: Orientation
  /** true: every frame auto-levels itself; false: shared levels (or roll auto when `levels` is null). */
  perFrameAuto: boolean
  levels: Levels | null
}

export const DEFAULT_BATCH_SETTINGS: Readonly<BatchSettings> = {
  invert: true,
  gamma: 1,
  contrast: 0,
  exposure: 0,
  orientation: { ...DEFAULT_ORIENTATION },
  perFrameAuto: true,
  levels: null,
}

export function cloneSettings(s: Readonly<BatchSettings>): BatchSettings {
  return {
    ...s,
    orientation: { ...s.orientation },
    levels: s.levels ? { ...s.levels } : null,
  }
}

export type FrameOverride = Partial<Adjustments> & { orientation?: Orientation }

/** Plain objects only (never reactive proxies). */
export interface EditorResult {
  adjustments: Adjustments
  orientation: Orientation
}

export interface FrameData {
  hist: Uint32Array
  override: FrameOverride | null
}

export function sumHistograms(hists: readonly Uint32Array[]): Uint32Array {
  const out = new Uint32Array(256)
  for (const h of hists) for (let v = 0; v < 256; v++) out[v]! += h[v]!
  return out
}

export function rollLevels(hists: readonly Uint32Array[], invert: boolean): Levels {
  if (hists.length === 0) return { blackPoint: 0, whitePoint: 255 }
  return autoLevels(sumHistograms(hists), invert)
}

function sharedLevels(frame: FrameData, settings: Readonly<BatchSettings>, roll: Levels, invert: boolean): Levels {
  if (settings.perFrameAuto) return autoLevels(frame.hist, invert)
  if (settings.levels) return { ...settings.levels }
  // Roll auto was computed with settings.invert; mirror it when the frame inverts differently.
  if (invert !== settings.invert) return { blackPoint: 255 - roll.whitePoint, whitePoint: 255 - roll.blackPoint }
  return { ...roll }
}

/** The frame's result under the shared settings, ignoring its override (D3). */
export function baseResult(frame: FrameData, settings: Readonly<BatchSettings>, roll: Levels): EditorResult {
  const lv = sharedLevels(frame, settings, roll, settings.invert)
  return {
    adjustments: {
      invert: settings.invert,
      blackPoint: lv.blackPoint,
      whitePoint: lv.whitePoint,
      gamma: settings.gamma,
      contrast: settings.contrast,
      exposure: settings.exposure,
    },
    orientation: { ...settings.orientation },
  }
}

/** Base result plus the frame's override (D4). */
export function effectiveResult(frame: FrameData, settings: Readonly<BatchSettings>, roll: Levels): EditorResult {
  const base = baseResult(frame, settings, roll)
  const ov = frame.override
  if (!ov) return base
  const adj = { ...base.adjustments }
  if (ov.invert !== undefined) {
    adj.invert = ov.invert
    if (ov.blackPoint === undefined && ov.whitePoint === undefined) {
      const lv = sharedLevels(frame, settings, roll, ov.invert)
      adj.blackPoint = lv.blackPoint
      adj.whitePoint = lv.whitePoint
    }
  }
  if (ov.blackPoint !== undefined) adj.blackPoint = ov.blackPoint
  if (ov.whitePoint !== undefined) adj.whitePoint = ov.whitePoint
  if (ov.gamma !== undefined) adj.gamma = ov.gamma
  if (ov.contrast !== undefined) adj.contrast = ov.contrast
  if (ov.exposure !== undefined) adj.exposure = ov.exposure
  return { adjustments: adj, orientation: { ...(ov.orientation ?? base.orientation) } }
}

const TOL = 1e-6
const NUMERIC_KEYS = ['blackPoint', 'whitePoint', 'gamma', 'contrast', 'exposure'] as const

/** Minimal difference between `edited` and `base`; null when identical (D4). */
export function diffOverride(base: EditorResult, edited: EditorResult): FrameOverride | null {
  const out: FrameOverride = {}
  if (edited.adjustments.invert !== base.adjustments.invert) out.invert = edited.adjustments.invert
  for (const k of NUMERIC_KEYS) {
    if (Math.abs(edited.adjustments[k] - base.adjustments[k]) > TOL) out[k] = edited.adjustments[k]
  }
  if (
    edited.orientation.rotation !== base.orientation.rotation ||
    edited.orientation.flipH !== base.orientation.flipH
  ) {
    out.orientation = { ...edited.orientation }
  }
  return Object.keys(out).length ? out : null
}

/** "Apply to all": adopt the editor's result as the shared settings (D5). */
export function settingsFromResult(settings: Readonly<BatchSettings>, edited: EditorResult): BatchSettings {
  const next = cloneSettings(settings)
  next.invert = edited.adjustments.invert
  next.gamma = edited.adjustments.gamma
  next.contrast = edited.adjustments.contrast
  next.exposure = edited.adjustments.exposure
  next.orientation = { ...edited.orientation }
  if (!next.perFrameAuto) {
    next.levels = { blackPoint: edited.adjustments.blackPoint, whitePoint: edited.adjustments.whitePoint }
  }
  return next
}

export function batchFileName(stamp: string, index: number, total: number): string {
  const pad = Math.max(3, String(total).length)
  return `${stamp}-${String(index + 1).padStart(pad, '0')}.jpg`
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

// ---- DOM helpers (main thread only) ----

/** Thumbnail plus the preview-resolution centre histogram. Never keeps decoded full-res data. */
export function analyzeSource(src: SourceImage): { thumb: LumImage; hist: Uint32Array } {
  const preview = toLuminance(src.bitmap, src.width, src.height, PREVIEW_EDGE)
  const hist = histogram(preview, 'center')
  const thumb = toLuminance(src.bitmap, src.width, src.height, THUMB_EDGE)
  return { thumb, hist }
}

export async function encodeCapture(src: SourceImage, name: string): Promise<File> {
  let canvas: AnyCanvas
  let owned = false
  if (src.bitmap instanceof HTMLCanvasElement) {
    canvas = src.bitmap
  } else {
    canvas = document.createElement('canvas')
    canvas.width = src.width
    canvas.height = src.height
    owned = true
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas is not available')
    ctx.drawImage(src.bitmap, 0, 0, src.width, src.height)
  }
  try {
    const blob = await canvasToBlob(canvas, 'image/jpeg', CAPTURE_QUALITY)
    return new File([blob], `${name}.jpg`, { type: 'image/jpeg' })
  } finally {
    if (owned) releaseCanvas(canvas)
  }
}

export const domCanvasFactory: CanvasFactory = (w, h) => {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

export function canShareFiles(): boolean {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') return false
    return navigator.canShare({ files: [new File([], 'x.jpg', { type: 'image/jpeg' })] })
  } catch {
    return false
  }
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

// ---- Zip (stored, streamed) ----

export class ZipBuilder {
  private chunks: Uint8Array[] = []
  private zip = new Zip((err, data) => {
    if (err) throw err
    this.chunks.push(data)
  })

  add(name: string, data: Uint8Array): void {
    const file = new ZipPassThrough(name)
    this.zip.add(file)
    file.push(data, true)
  }

  finish(): Blob {
    this.zip.end()
    const blob = new Blob(this.chunks as BlobPart[], { type: 'application/zip' })
    this.chunks = []
    return blob
  }
}

// ---- Export orchestration ----

export interface RenderJob {
  id: string
  name: string
  file: File
  lut: Uint8Array
  orientation: Orientation
}

export interface RenderOutput {
  id: string
  name: string
  data: Uint8Array
}

export type RenderEngine = 'worker' | 'main'

export interface RenderFailure {
  id: string
  name: string
  message: string
}

export interface RenderOptions {
  signal?: AbortSignal
  quality?: number
  maxPixels?: number
  /** 'main' skips the worker; 'worker' and 'auto' try it and fall back to the main thread. */
  engine?: RenderEngine | 'auto'
  onEngine?(engine: RenderEngine): void
  onOutput(out: RenderOutput, done: number, total: number): void | Promise<void>
  onFailure?(f: RenderFailure, done: number, total: number): void
}

/** Decode, render and encode one frame on the main thread. */
export async function renderOnMainThread(
  job: RenderJob,
  quality = EXPORT_QUALITY,
  maxPixels = MAX_PIXELS,
): Promise<Uint8Array> {
  const src = await loadImageFile(job.file)
  let canvas: AnyCanvas | null = null
  try {
    canvas = renderPositive(src.bitmap, src.width, src.height, job.lut, job.orientation, domCanvasFactory, maxPixels)
    src.dispose?.()
    const blob = await canvasToBlob(canvas, 'image/jpeg', quality)
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    src.dispose?.()
    if (canvas) releaseCanvas(canvas)
  }
}

class WorkerFatalError extends Error {}

interface WorkerSession {
  ready: Promise<boolean>
  render(job: RenderJob, quality: number, maxPixels: number): Promise<Uint8Array>
  terminate(): void
}

function openWorker(): WorkerSession | null {
  let worker: Worker
  try {
    worker = new Worker(new URL('./batch.worker.ts', import.meta.url), { type: 'module' })
  } catch {
    return null
  }
  let pending: { id: string; resolve(d: Uint8Array): void; reject(e: Error): void } | null = null
  let settleReady: (ok: boolean) => void = () => {}
  const ready = new Promise<boolean>((resolve) => {
    settleReady = resolve
    setTimeout(() => resolve(false), WORKER_READY_TIMEOUT_MS)
  })
  const fail = (e: Error): void => {
    settleReady(false)
    const p = pending
    pending = null
    p?.reject(e)
  }
  worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
    const m = e.data
    if (m.type === 'ready') {
      settleReady(m.ok)
    } else if (pending && pending.id === m.id) {
      const p = pending
      pending = null
      if (m.type === 'done') p.resolve(new Uint8Array(m.buffer))
      else p.reject(new Error(`${m.stage}: ${m.message}`))
    }
  }
  worker.onerror = (e) => fail(new WorkerFatalError(e.message || 'Worker error'))
  worker.onmessageerror = () => fail(new WorkerFatalError('Worker message error'))
  return {
    ready,
    render(job, quality, maxPixels) {
      return new Promise<Uint8Array>((resolve, reject) => {
        pending = { id: job.id, resolve, reject }
        const lut = job.lut.slice()
        const req: WorkerRenderRequest = {
          type: 'render',
          id: job.id,
          file: job.file,
          lut,
          orientation: { ...job.orientation },
          quality,
          maxPixels,
        }
        try {
          worker.postMessage(req, [lut.buffer])
        } catch (e) {
          pending = null
          reject(new WorkerFatalError(e instanceof Error ? e.message : String(e)))
        }
      })
    },
    terminate() {
      worker.onmessage = null
      worker.onerror = null
      worker.terminate()
      settleReady(false)
      const p = pending
      pending = null
      p?.reject(new WorkerFatalError('Worker terminated'))
    },
  }
}

const yieldToUi = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/**
 * Render jobs one at a time (bounded memory). Uses a worker when usable, otherwise (or per item on a
 * worker error) the main thread. Abort terminates the worker and rejects with an AbortError.
 */
export async function renderBatch(
  jobs: readonly RenderJob[],
  opts: RenderOptions,
): Promise<{ engine: RenderEngine; failed: RenderFailure[] }> {
  const { signal } = opts
  const quality = opts.quality ?? EXPORT_QUALITY
  const maxPixels = opts.maxPixels ?? MAX_PIXELS
  const total = jobs.length
  const failed: RenderFailure[] = []
  const abortError = (): DOMException => new DOMException('Aborted', 'AbortError')
  if (signal?.aborted) throw abortError()

  let session: WorkerSession | null = opts.engine === 'main' ? null : openWorker()
  let aborted: Promise<never> | null = null
  const onAbort = (): void => session?.terminate()
  if (signal) {
    aborted = new Promise<never>((_, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          onAbort()
          reject(abortError())
        },
        { once: true },
      )
    })
    aborted.catch(() => {})
  }
  const guard = <T>(p: Promise<T>): Promise<T> => (aborted ? Promise.race([p, aborted]) : p)

  try {
    if (session) {
      const ok = await guard(session.ready)
      if (!ok) {
        session.terminate()
        session = null
      }
    }
    let engine: RenderEngine = session ? 'worker' : 'main'
    opts.onEngine?.(engine)

    let done = 0
    for (const job of jobs) {
      if (signal?.aborted) throw abortError()
      try {
        let data: Uint8Array
        if (session) {
          try {
            data = await guard(session.render(job, quality, maxPixels))
          } catch (e) {
            if (signal?.aborted) throw abortError()
            if (e instanceof WorkerFatalError) {
              session.terminate()
              session = null
              engine = 'main'
              opts.onEngine?.(engine)
            }
            data = await guard(renderOnMainThread(job, quality, maxPixels))
          }
        } else {
          await yieldToUi()
          data = await guard(renderOnMainThread(job, quality, maxPixels))
        }
        done++
        await guard(Promise.resolve(opts.onOutput({ id: job.id, name: job.name, data }, done, total)))
      } catch (e) {
        if (signal?.aborted || (e instanceof DOMException && e.name === 'AbortError')) throw abortError()
        done++
        const failure: RenderFailure = {
          id: job.id,
          name: job.name,
          message: e instanceof Error ? e.message : String(e),
        }
        failed.push(failure)
        opts.onFailure?.(failure, done, total)
      }
    }
    return { engine, failed }
  } finally {
    session?.terminate()
  }
}
