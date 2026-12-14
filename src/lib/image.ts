export interface SourceImage {
  bitmap: CanvasImageSource
  width: number
  height: number
  name: string
  dispose?: () => void
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface FrameGuide {
  id: 'full' | '3:2' | '1:1' | '6:7' | '4:5'
  label: string
  aspect: number | null
}

export const FRAME_GUIDES: readonly FrameGuide[] = [
  { id: 'full', label: 'Full', aspect: null },
  { id: '3:2', label: '35mm', aspect: 1.5 },
  { id: '1:1', label: '6×6', aspect: 1 },
  { id: '6:7', label: '6×7', aspect: 7 / 6 },
  { id: '4:5', label: '4×5', aspect: 1.25 },
]

export class ImageLoadError extends Error {
  override name = 'ImageLoadError'
}

const pad = (n: number): string => String(n).padStart(2, '0')

export function timestampName(prefix = 'neggy', d = new Date()): string {
  const date = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
  const time = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  return `${prefix}-${date}-${time}`
}

export function outputFileName(name: string): string {
  return `${name}-positive.jpg`
}

function baseName(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  const base = dot > 0 ? fileName.slice(0, dot) : fileName
  return base.trim()
}

function isHeic(file: File): boolean {
  return /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name)
}

async function decodeWithImg(file: File): Promise<SourceImage> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return {
      bitmap: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      name: '',
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function loadImageFile(file: File): Promise<SourceImage> {
  if (file.type && !file.type.startsWith('image/')) {
    throw new ImageLoadError('Please choose an image file.')
  }
  const name = baseName(file.name) || timestampName()

  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return {
        bitmap: bmp,
        width: bmp.width,
        height: bmp.height,
        name,
        dispose: () => bmp.close(),
      }
    } catch {
      // fall through to <img> decoding
    }
  }

  try {
    const src = await decodeWithImg(file)
    if (src.width < 1 || src.height < 1) throw new Error('empty image')
    return { ...src, name }
  } catch {
    throw new ImageLoadError(
      isHeic(file)
        ? "This browser can't open HEIC photos. Export the photo as JPEG, or use the in-app camera."
        : "Couldn't read this image. Try a JPEG or PNG.",
    )
  }
}

export function guideRect(
  frameWidth: number,
  frameHeight: number,
  aspect: number | null,
  margin = 0.9,
): Rect {
  if (aspect === null) return { x: 0, y: 0, width: frameWidth, height: frameHeight }
  const a = frameWidth >= frameHeight ? aspect : 1 / aspect
  const maxW = frameWidth * margin
  const maxH = frameHeight * margin
  let w = maxW
  let h = w / a
  if (h > maxH) {
    h = maxH
    w = h * a
  }
  const width = Math.round(w)
  const height = Math.round(h)
  return {
    x: Math.round((frameWidth - width) / 2),
    y: Math.round((frameHeight - height) / 2),
    width,
    height,
  }
}

export function captureFrame(video: HTMLVideoElement, crop: Rect, name?: string): SourceImage {
  const canvas = document.createElement('canvas')
  canvas.width = crop.width
  canvas.height = crop.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new ImageLoadError("Couldn't capture a frame from the camera.")
  ctx.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height)
  return {
    bitmap: canvas,
    width: crop.width,
    height: crop.height,
    name: name ?? timestampName(),
    dispose: () => {
      canvas.width = 0
    },
  }
}
