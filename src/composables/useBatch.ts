import { computed, markRaw, reactive, readonly, ref, shallowRef, watch } from 'vue'
import type { ComputedRef, DeepReadonly, Ref, ShallowRef } from 'vue'
import {
  DEFAULT_BATCH_SETTINGS,
  EXPORT_QUALITY,
  SHARE_CHUNK,
  ZipBuilder,
  analyzeSource,
  baseResult,
  batchFileName,
  chunk,
  cloneSettings,
  diffOverride,
  downloadBlob,
  effectiveResult,
  encodeCapture,
  renderBatch,
  rollLevels,
  settingsFromResult,
} from '../lib/batch'
import type {
  BatchSettings,
  EditorResult,
  FrameData,
  FrameOverride,
  Levels,
  RenderEngine,
  RenderFailure,
  RenderJob,
} from '../lib/batch'
import { ImageLoadError, loadImageFile, timestampName } from '../lib/image'
import type { SourceImage } from '../lib/image'
import { buildLut } from '../lib/negative'
import type { LumImage } from '../lib/negative'

export interface BatchItem extends FrameData {
  readonly id: string
  readonly name: string
  readonly file: File
  readonly width: number
  readonly height: number
  readonly thumb: LumImage
  readonly hist: Uint32Array
  readonly override: FrameOverride | null
}

export interface AddState {
  active: boolean
  done: number
  total: number
  errors: string[]
}

export type ExportMode = 'share' | 'zip'
export type ExportStatus = 'idle' | 'running' | 'ready' | 'cancelled' | 'error'

export interface ExportState {
  status: ExportStatus
  mode: ExportMode | null
  done: number
  total: number
  engine: RenderEngine | null
  error: string
  failed: RenderFailure[]
}

export type ExportOutput =
  | { mode: 'zip'; blob: Blob; name: string }
  | { mode: 'share'; chunks: File[][]; shared: boolean[] }

export interface BatchStore {
  items: Readonly<ShallowRef<readonly BatchItem[]>>
  settings: BatchSettings
  roll: ComputedRef<Levels>
  count: ComputedRef<number>
  adding: DeepReadonly<AddState>
  pendingCaptures: Readonly<Ref<number>>
  exportState: DeepReadonly<ExportState>
  output: Readonly<ShallowRef<ExportOutput | null>>
  addFiles(files: Iterable<File>): Promise<void>
  addCapture(source: SourceImage): Promise<void>
  dismissAddErrors(): void
  remove(id: string): void
  clear(): void
  getItem(id: string): BatchItem | undefined
  base(item: BatchItem): EditorResult
  effective(item: BatchItem): EditorResult
  setResult(id: string, edited: EditorResult): void
  resetFrame(id: string): void
  applyToAll(id: string, edited: EditorResult): void
  startExport(mode: ExportMode): Promise<void>
  cancelExport(): void
  shareChunk(index: number): Promise<void>
  downloadZip(): void
  dismissExport(): void
}

let seq = 0

function createStore(): BatchStore {
  const items = shallowRef<readonly BatchItem[]>([])
  const settings = reactive<BatchSettings>(cloneSettings(DEFAULT_BATCH_SETTINGS))
  const roll = computed(() =>
    rollLevels(
      items.value.map((i) => i.hist),
      settings.invert,
    ),
  )
  const count = computed(() => items.value.length)

  const adding = reactive<AddState>({ active: false, done: 0, total: 0, errors: [] })
  const pendingCaptures = ref(0)
  const exportState = reactive<ExportState>({
    status: 'idle',
    mode: null,
    done: 0,
    total: 0,
    engine: null,
    error: '',
    failed: [],
  })
  const output = shallowRef<ExportOutput | null>(null)

  // ---- adding (D10: one promise queue, one decode at a time) ----
  let queue: Promise<void> = Promise.resolve()
  let outstanding = 0

  function beginTask(): void {
    if (outstanding === 0) {
      adding.done = 0
      adding.total = 0
      adding.errors = []
    }
    outstanding++
    adding.total++
    adding.active = true
  }

  function endTask(): void {
    outstanding--
    adding.done++
    if (outstanding === 0) adding.active = false
  }

  function enqueue(task: () => Promise<void>): Promise<void> {
    const run = queue.then(task)
    queue = run.catch(() => {})
    return run
  }

  function pushItem(file: File, src: SourceImage): void {
    const { thumb, hist } = analyzeSource(src)
    const item: BatchItem = {
      id: `f${++seq}`,
      name: src.name,
      file: markRaw(file),
      width: src.width,
      height: src.height,
      thumb: markRaw(thumb),
      hist: markRaw(hist),
      override: null,
    }
    items.value = [...items.value, item]
  }

  const errorText = (e: unknown): string =>
    e instanceof ImageLoadError || e instanceof Error ? e.message : String(e)

  function addFiles(files: Iterable<File>): Promise<void> {
    const list = Array.from(files)
    const tasks: Promise<void>[] = []
    for (const file of list) {
      beginTask()
      tasks.push(
        enqueue(async () => {
          try {
            if (file.type && !file.type.startsWith('image/')) {
              throw new ImageLoadError('Please choose an image file.')
            }
            const src = await loadImageFile(file)
            try {
              pushItem(file, src)
            } finally {
              src.dispose?.()
            }
          } catch (e) {
            adding.errors.push(`${file.name}: ${errorText(e)}`)
          } finally {
            endTask()
          }
        }),
      )
    }
    return Promise.all(tasks).then(() => undefined)
  }

  function addCapture(source: SourceImage): Promise<void> {
    pendingCaptures.value++
    beginTask()
    return enqueue(async () => {
      try {
        const file = await encodeCapture(source, source.name)
        pushItem(file, source)
      } catch (e) {
        adding.errors.push(`${source.name}: ${errorText(e)}`)
      } finally {
        source.dispose?.()
        pendingCaptures.value--
        endTask()
      }
    })
  }

  function dismissAddErrors(): void {
    adding.errors = []
  }

  // ---- reading / editing ----
  const getItem = (id: string): BatchItem | undefined => items.value.find((i) => i.id === id)
  const base = (item: BatchItem): EditorResult => baseResult(item, settings, roll.value)
  const effective = (item: BatchItem): EditorResult => effectiveResult(item, settings, roll.value)

  function setOverride(id: string, override: FrameOverride | null): void {
    items.value = items.value.map((i) => (i.id === id ? { ...i, override } : i))
  }

  function setResult(id: string, edited: EditorResult): void {
    const item = getItem(id)
    if (!item) return
    setOverride(id, diffOverride(base(item), edited))
  }

  function resetFrame(id: string): void {
    if (getItem(id)?.override) setOverride(id, null)
  }

  function applyToAll(id: string, edited: EditorResult): void {
    const item = getItem(id)
    if (!item) return
    Object.assign(settings, settingsFromResult(settings, edited))
    items.value = items.value.map((i) => (i.override ? { ...i, override: null } : i))
    const cleared = getItem(id)
    if (cleared) setOverride(id, diffOverride(base(cleared), edited))
  }

  function remove(id: string): void {
    if (!getItem(id)) return
    items.value = items.value.filter((i) => i.id !== id)
  }

  function clear(): void {
    if (exportState.status === 'running') return
    items.value = []
    Object.assign(settings, cloneSettings(DEFAULT_BATCH_SETTINGS))
    dismissExport()
  }

  // ---- export ----
  let abort: AbortController | null = null

  function dismissExport(): void {
    if (exportState.status === 'running') return
    output.value = null
    exportState.status = 'idle'
    exportState.mode = null
    exportState.done = 0
    exportState.total = 0
    exportState.engine = null
    exportState.error = ''
    exportState.failed = []
  }

  async function startExport(mode: ExportMode): Promise<void> {
    if (exportState.status === 'running' || items.value.length === 0) return
    dismissExport()
    const list = items.value
    const stamp = timestampName()
    const jobs: RenderJob[] = list.map((item, i) => {
      const eff = effective(item)
      return {
        id: item.id,
        name: batchFileName(stamp, i, list.length),
        file: item.file,
        lut: buildLut(eff.adjustments),
        orientation: { ...eff.orientation },
      }
    })

    const controller = new AbortController()
    abort = controller
    exportState.status = 'running'
    exportState.mode = mode
    exportState.total = jobs.length
    exportState.done = 0

    const zip = mode === 'zip' ? new ZipBuilder() : null
    const files: File[] = []
    try {
      const result = await renderBatch(jobs, {
        signal: controller.signal,
        quality: EXPORT_QUALITY,
        onEngine: (e) => {
          exportState.engine = e
        },
        onOutput: (out, done) => {
          if (zip) zip.add(out.name, out.data)
          else files.push(new File([out.data as BlobPart], out.name, { type: 'image/jpeg' }))
          exportState.done = done
        },
        onFailure: (f, done) => {
          exportState.failed.push(f)
          exportState.done = done
        },
      })
      exportState.engine = result.engine
      if (result.failed.length >= jobs.length) {
        exportState.status = 'error'
        exportState.error = 'No frames could be exported'
        return
      }
      if (zip) {
        const name = `${stamp}.zip`
        output.value = { mode: 'zip', blob: zip.finish(), name }
        exportState.status = 'ready'
        downloadZip()
      } else {
        const chunks = chunk(files, SHARE_CHUNK)
        output.value = { mode: 'share', chunks, shared: chunks.map(() => false) }
        exportState.status = 'ready'
      }
    } catch (e) {
      output.value = null
      if (e instanceof DOMException && e.name === 'AbortError') {
        exportState.status = 'cancelled'
      } else {
        exportState.status = 'error'
        exportState.error = errorText(e) || 'Export failed'
      }
    } finally {
      if (abort === controller) abort = null
    }
  }

  function cancelExport(): void {
    abort?.abort()
  }

  /** Call directly from a click handler: navigator.share needs the user activation. */
  function shareChunk(index: number): Promise<void> {
    const out = output.value
    const files = out?.mode === 'share' ? out.chunks[index] : undefined
    if (!out || out.mode !== 'share' || !files) return Promise.resolve()
    if (typeof navigator.share !== 'function') {
      exportState.error = 'Sharing is not available in this browser'
      return Promise.resolve()
    }
    let pending: Promise<void>
    try {
      pending = navigator.share({ files, title: 'Neggy' })
    } catch (e) {
      exportState.error = errorText(e)
      return Promise.resolve()
    }
    return pending.then(
      () => {
        exportState.error = ''
        const cur = output.value
        if (cur && cur.mode === 'share' && cur.chunks === out.chunks) {
          output.value = { ...cur, shared: cur.shared.map((s, i) => s || i === index) }
        }
      },
      (e: unknown) => {
        if (e instanceof DOMException && e.name === 'AbortError') return
        exportState.error = errorText(e) || 'Share failed'
      },
    )
  }

  function downloadZip(): void {
    const out = output.value
    if (out?.mode === 'zip') downloadBlob(out.blob, out.name)
  }

  // ---- leave-page guard while frames exist ----
  const onBeforeUnload = (e: BeforeUnloadEvent): void => {
    e.preventDefault()
    e.returnValue = ''
  }
  if (typeof window !== 'undefined') {
    watch(
      () => items.value.length > 0,
      (has) => {
        if (has) window.addEventListener('beforeunload', onBeforeUnload)
        else window.removeEventListener('beforeunload', onBeforeUnload)
      },
      { flush: 'sync' },
    )
  }

  return {
    items,
    settings,
    roll,
    count,
    adding: readonly(adding),
    pendingCaptures: readonly(pendingCaptures),
    exportState: readonly(exportState),
    output,
    addFiles,
    addCapture,
    dismissAddErrors,
    remove,
    clear,
    getItem,
    base,
    effective,
    setResult,
    resetFrame,
    applyToAll,
    startExport,
    cancelExport,
    shareChunk,
    downloadZip,
    dismissExport,
  }
}

let store: BatchStore | null = null

export function useBatch(): BatchStore {
  return (store ??= createStore())
}
