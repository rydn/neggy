export interface LumImage {
  width: number
  height: number
  data: Uint8Array
}

export interface Adjustments {
  invert: boolean
  blackPoint: number
  whitePoint: number
  gamma: number
  contrast: number
  exposure: number
}

export type Rotation = 0 | 90 | 180 | 270

export interface Orientation {
  rotation: Rotation
  flipH: boolean
}

export type HistogramRegion = 'center' | 'full'

export const DEFAULT_ADJUSTMENTS: Readonly<Adjustments> = {
  invert: true,
  blackPoint: 0,
  whitePoint: 255,
  gamma: 1,
  contrast: 0,
  exposure: 0,
}

export const NEUTRAL_ADJUSTMENTS: Readonly<Adjustments> = {
  invert: false,
  blackPoint: 0,
  whitePoint: 255,
  gamma: 1,
  contrast: 0,
  exposure: 0,
}

export const DEFAULT_ORIENTATION: Readonly<Orientation> = { rotation: 0, flipH: false }

export const MAX_PIXELS = 16_000_000
export const PREVIEW_EDGE = 1600

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)

export function fitSize(
  width: number,
  height: number,
  maxEdge = Infinity,
  maxPixels = MAX_PIXELS,
): { width: number; height: number } {
  const s = Math.min(1, maxEdge / Math.max(width, height), Math.sqrt(maxPixels / (width * height)))
  return {
    width: Math.max(1, Math.floor(width * s)),
    height: Math.max(1, Math.floor(height * s)),
  }
}

export function orientedSize(
  width: number,
  height: number,
  rotation: Rotation,
): { width: number; height: number } {
  return rotation === 90 || rotation === 270 ? { width: height, height: width } : { width, height }
}

export function luminanceFromRGBA(rgba: ArrayLike<number>, width: number, height: number): LumImage {
  const n = width * height
  const data = new Uint8Array(n)
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    data[i] = ((299 * rgba[j]! + 587 * rgba[j + 1]! + 114 * rgba[j + 2]! + 500) / 1000) | 0
  }
  return { width, height, data }
}

export function toLuminance(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxEdge = Infinity,
  maxPixels = MAX_PIXELS,
): LumImage {
  const { width, height } = fitSize(srcWidth, srcHeight, maxEdge, maxPixels)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('Canvas is not available')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, width, height)
    const img = ctx.getImageData(0, 0, width, height)
    return luminanceFromRGBA(img.data, width, height)
  } finally {
    canvas.width = 0
  }
}

export function histogram(lum: LumImage, region: HistogramRegion = 'full'): Uint32Array {
  const hist = new Uint32Array(256)
  const { width, height, data } = lum
  let x0 = 0
  let x1 = width
  let y0 = 0
  let y1 = height
  if (region === 'center') {
    x0 = Math.floor(width * 0.1)
    x1 = Math.max(x0 + 1, Math.ceil(width * 0.9))
    y0 = Math.floor(height * 0.1)
    y1 = Math.max(y0 + 1, Math.ceil(height * 0.9))
    x1 = Math.min(x1, width)
    y1 = Math.min(y1, height)
  }
  for (let y = y0; y < y1; y++) {
    const row = y * width
    for (let x = x0; x < x1; x++) hist[data[row + x]!]!++
  }
  return hist
}

export function autoLevels(
  hist: Uint32Array,
  invert: boolean,
  clipLow = 0.002,
  clipHigh = 0.998,
): { blackPoint: number; whitePoint: number } {
  let total = 0
  for (let v = 0; v < 256; v++) total += hist[v]!
  if (total === 0) return { blackPoint: 0, whitePoint: 255 }
  const lowTarget = total * clipLow
  const highTarget = total * clipHigh
  let lowIn = -1
  let highIn = -1
  let cum = 0
  for (let v = 0; v < 256; v++) {
    cum += hist[v]!
    if (lowIn < 0 && cum >= lowTarget) lowIn = v
    if (highIn < 0 && cum >= highTarget) {
      highIn = v
      break
    }
  }
  if (lowIn < 0) lowIn = 0
  if (highIn < 0) highIn = 255
  let black = invert ? 255 - highIn : lowIn
  let white = invert ? 255 - lowIn : highIn
  if (white <= black) {
    if (black >= 255) {
      black = 254
      white = 255
    } else {
      white = black + 1
    }
  }
  return { blackPoint: black, whitePoint: white }
}

export function buildLut(adj: Adjustments): Uint8Array {
  const lut = new Uint8Array(256)
  const range = Math.max(1, adj.whitePoint - adj.blackPoint)
  const invGamma = 1 / adj.gamma
  const slope = adj.contrast >= 0 ? 1 / (1 - 0.95 * adj.contrast) : 1 + 0.95 * adj.contrast
  const gain = 2 ** adj.exposure
  for (let v = 0; v < 256; v++) {
    const p = adj.invert ? 255 - v : v
    let x = clamp01((p - adj.blackPoint) / range)
    x = x ** invGamma
    x = clamp01((x - 0.5) * slope + 0.5)
    x = clamp01(x * gain)
    lut[v] = Math.round(x * 255)
  }
  return lut
}

export function remapHistogram(hist: Uint32Array, lut: Uint8Array): Uint32Array {
  const out = new Uint32Array(256)
  for (let v = 0; v < 256; v++) out[lut[v]!]! += hist[v]!
  return out
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

export function renderToCanvas(
  lum: LumImage,
  lut: Uint8Array,
  target: HTMLCanvasElement,
  orientation: Orientation = DEFAULT_ORIENTATION,
): void {
  const { width, height, data } = lum
  const out = orientedSize(width, height, orientation.rotation)
  target.width = out.width
  target.height = out.height
  const ctx = target.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available')

  const image = new ImageData(width, height)
  const n = width * height
  if (LITTLE_ENDIAN) {
    const px = new Uint32Array(image.data.buffer)
    for (let i = 0; i < n; i++) {
      const v = lut[data[i]!]!
      px[i] = 0xff000000 | (v << 16) | (v << 8) | v
    }
  } else {
    const bytes = image.data
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const v = lut[data[i]!]!
      bytes[j] = v
      bytes[j + 1] = v
      bytes[j + 2] = v
      bytes[j + 3] = 255
    }
  }

  if (orientation.rotation === 0 && !orientation.flipH) {
    ctx.putImageData(image, 0, 0)
    return
  }

  const scratch = document.createElement('canvas')
  scratch.width = width
  scratch.height = height
  try {
    const sctx = scratch.getContext('2d')
    if (!sctx) throw new Error('Canvas is not available')
    sctx.putImageData(image, 0, 0)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.translate(out.width / 2, out.height / 2)
    if (orientation.flipH) ctx.scale(-1, 1)
    ctx.rotate((orientation.rotation * Math.PI) / 180)
    ctx.drawImage(scratch, -width / 2, -height / 2)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
  } finally {
    scratch.width = 0
  }
}

export function exportBlob(
  lum: LumImage,
  lut: Uint8Array,
  orientation: Orientation,
  type = 'image/jpeg',
  quality = 0.95,
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  return new Promise<Blob>((resolve, reject) => {
    try {
      renderToCanvas(lum, lut, canvas, orientation)
    } catch (e) {
      canvas.width = 0
      reject(e)
      return
    }
    canvas.toBlob(
      (blob) => {
        canvas.width = 0
        if (blob) resolve(blob)
        else reject(new Error('Export failed'))
      },
      type,
      quality,
    )
  })
}

// ---- Canvas-agnostic full-resolution pipeline (main thread and worker) ----
// Nothing below touches `document`; callers pass a CanvasFactory.

export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas
export type AnyContext2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
export type CanvasFactory = (width: number, height: number) => AnyCanvas

export const offscreenCanvasFactory: CanvasFactory = (w, h) => new OffscreenCanvas(w, h)

export function context2d(canvas: AnyCanvas, willReadFrequently = false): AnyContext2D {
  const ctx = (canvas as HTMLCanvasElement).getContext('2d', { willReadFrequently }) as AnyContext2D | null
  if (!ctx) throw new Error('Canvas is not available')
  return ctx
}

/** In place: RGBA -> luminance (same rounding as luminanceFromRGBA) -> LUT -> grey, alpha 255. */
export function applyLutRGBA(rgba: Uint8ClampedArray, lut: Uint8Array): void {
  const n = rgba.length >> 2
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const v = lut[((299 * rgba[j]! + 587 * rgba[j + 1]! + 114 * rgba[j + 2]! + 500) / 1000) | 0]!
    rgba[j] = v
    rgba[j + 1] = v
    rgba[j + 2] = v
    rgba[j + 3] = 255
  }
}

export function canvasToBlob(canvas: AnyCanvas, type = 'image/jpeg', quality = 0.92): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality })
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Export failed'))), type, quality),
  )
}

export function releaseCanvas(canvas: AnyCanvas): void {
  canvas.width = 0
  canvas.height = 0
}

export function renderPositive(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  lut: Uint8Array,
  orientation: Orientation,
  create: CanvasFactory,
  maxPixels = MAX_PIXELS,
): AnyCanvas {
  const { width, height } = fitSize(srcWidth, srcHeight, Infinity, maxPixels)
  const work = create(width, height)
  const ctx = context2d(work, true)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, width, height)
  const img = ctx.getImageData(0, 0, width, height)
  applyLutRGBA(img.data, lut)
  ctx.putImageData(img, 0, 0)
  if (orientation.rotation === 0 && !orientation.flipH) return work
  const out = orientedSize(width, height, orientation.rotation)
  const dst = create(out.width, out.height)
  try {
    const dctx = context2d(dst)
    dctx.translate(out.width / 2, out.height / 2)
    if (orientation.flipH) dctx.scale(-1, 1)
    dctx.rotate((orientation.rotation * Math.PI) / 180)
    dctx.drawImage(work, -width / 2, -height / 2)
  } finally {
    releaseCanvas(work)
  }
  return dst
}
