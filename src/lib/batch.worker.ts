import type { Orientation } from './negative'
import { MAX_PIXELS, canvasToBlob, offscreenCanvasFactory, releaseCanvas, renderPositive } from './negative'

export interface WorkerRenderRequest {
  type: 'render'
  id: string
  file: Blob
  lut: Uint8Array
  orientation: Orientation
  quality: number
  maxPixels: number
}
export type WorkerRequest = WorkerRenderRequest
export type WorkerErrorStage = 'decode' | 'render' | 'encode'
export type WorkerResponse =
  | { type: 'ready'; ok: boolean; reason?: string }
  | { type: 'done'; id: string; buffer: ArrayBuffer; mime: string }
  | { type: 'error'; id: string; stage: WorkerErrorStage; message: string }

interface WorkerScope {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void
}
const scope = self as unknown as WorkerScope

function probe(): WorkerResponse {
  try {
    if (typeof createImageBitmap !== 'function') return { type: 'ready', ok: false, reason: 'createImageBitmap' }
    if (typeof OffscreenCanvas === 'undefined') return { type: 'ready', ok: false, reason: 'OffscreenCanvas' }
    const c = new OffscreenCanvas(1, 1)
    if (!c.getContext('2d') || typeof c.convertToBlob !== 'function')
      return { type: 'ready', ok: false, reason: 'OffscreenCanvas 2d' }
    return { type: 'ready', ok: true }
  } catch (e) {
    return { type: 'ready', ok: false, reason: String(e) }
  }
}

async function render(req: WorkerRenderRequest): Promise<void> {
  let stage: WorkerErrorStage = 'decode'
  let bmp: ImageBitmap | null = null
  try {
    bmp = await createImageBitmap(req.file, { imageOrientation: 'from-image' })
    stage = 'render'
    const canvas = renderPositive(bmp, bmp.width, bmp.height, req.lut, req.orientation, offscreenCanvasFactory, req.maxPixels || MAX_PIXELS)
    bmp.close()
    bmp = null
    stage = 'encode'
    try {
      const blob = await canvasToBlob(canvas, 'image/jpeg', req.quality)
      const buffer = await blob.arrayBuffer()
      scope.postMessage({ type: 'done', id: req.id, buffer, mime: blob.type || 'image/jpeg' }, [buffer])
    } finally {
      releaseCanvas(canvas)
    }
  } catch (e) {
    bmp?.close()
    scope.postMessage({ type: 'error', id: req.id, stage, message: e instanceof Error ? e.message : String(e) })
  }
}

scope.onmessage = (e) => {
  if (e.data.type === 'render') void render(e.data)
}
scope.postMessage(probe())
