<script setup lang="ts">
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { SourceImage } from '../lib/image'
import type { EditorResult } from '../lib/batch'
import { outputFileName } from '../lib/image'
import type { Adjustments, Orientation, Rotation } from '../lib/negative'
import {
  DEFAULT_ADJUSTMENTS,
  DEFAULT_ORIENTATION,
  MAX_PIXELS,
  NEUTRAL_ADJUSTMENTS,
  PREVIEW_EDGE,
  autoLevels,
  buildLut,
  exportBlob,
  histogram,
  remapHistogram,
  renderToCanvas,
  toLuminance,
} from '../lib/negative'

const props = withDefaults(
  defineProps<{
    source: SourceImage
    mode?: 'single' | 'batch'
    initial?: EditorResult
    base?: EditorResult
    batchCount?: number
  }>(),
  { mode: 'single', batchCount: 0 },
)
const emit = defineEmits<{
  back: []
  done: [result: EditorResult]
  applyAll: [result: EditorResult]
}>()
const isBatch = computed(() => props.mode === 'batch')

const preview = markRaw(
  toLuminance(props.source.bitmap, props.source.width, props.source.height, PREVIEW_EDGE),
)
const centerHist = histogram(preview, 'center')
const fullHist = histogram(preview, 'full')

const adj = reactive<Adjustments>(
  props.mode === 'batch' && props.initial
    ? { ...props.initial.adjustments }
    : { ...DEFAULT_ADJUSTMENTS, ...autoLevels(centerHist, DEFAULT_ADJUSTMENTS.invert) },
)
const orientation = reactive<Orientation>(
  props.mode === 'batch' && props.initial
    ? { ...props.initial.orientation }
    : { ...DEFAULT_ORIENTATION },
)
const comparing = ref(false)
const exporting = ref(false)
const errorMsg = ref('')

const canvasEl = ref<HTMLCanvasElement | null>(null)
const histEl = ref<HTMLCanvasElement | null>(null)

const canShareFiles = computed(() => {
  try {
    return (
      typeof navigator !== 'undefined' &&
      typeof navigator.canShare === 'function' &&
      !!navigator.canShare({ files: [new File([], 'x.jpg', { type: 'image/jpeg' })] })
    )
  } catch {
    return false
  }
})

const autoValues = () => autoLevels(centerHist, adj.invert)

// ---- rendering (one render per animation frame) ----
let raf = 0
let unmounted = false

function schedule() {
  if (raf || unmounted) return
  raf = requestAnimationFrame(() => {
    raf = 0
    render()
  })
}

function render() {
  const canvas = canvasEl.value
  if (!canvas) return
  const lut = buildLut(comparing.value ? NEUTRAL_ADJUSTMENTS : adj)
  renderToCanvas(preview, lut, canvas, orientation)
  drawHistogram(remapHistogram(fullHist, lut))
}

function drawHistogram(h: Uint32Array) {
  const c = histEl.value
  const ctx = c?.getContext('2d')
  if (!c || !ctx) return
  const w = c.width
  const hgt = c.height
  ctx.clearRect(0, 0, w, hgt)
  let max = 0
  const vals = new Float32Array(256)
  for (let i = 0; i < 256; i++) {
    vals[i] = Math.log1p(h[i] ?? 0)
    if (vals[i]! > max) max = vals[i]!
  }
  if (max <= 0) return
  ctx.fillStyle = getComputedStyle(c).getPropertyValue('--text-dim').trim() || '#9a9aa1'
  const bw = w / 256
  for (let i = 0; i < 256; i++) {
    const bh = (vals[i]! / max) * hgt
    ctx.fillRect(i * bw, hgt - bh, Math.ceil(bw), bh)
  }
}

watch([adj, orientation, comparing], schedule, { deep: true })
onMounted(schedule)
onBeforeUnmount(() => {
  unmounted = true
  if (raf) cancelAnimationFrame(raf)
  raf = 0
  window.removeEventListener('keyup', onWindowKeyup)
  // free transient canvases
  if (canvasEl.value) {
    canvasEl.value.width = 0
    canvasEl.value.height = 0
  }
  if (histEl.value) histEl.value.width = 0
  if (urlTimer) {
    clearTimeout(urlTimer)
    if (lastUrl) URL.revokeObjectURL(lastUrl)
  }
})

// ---- controls ----
function setBlack(e: Event) {
  const v = Math.round(Number((e.target as HTMLInputElement).value))
  adj.blackPoint = Math.min(254, Math.max(0, v))
  if (adj.whitePoint <= adj.blackPoint) adj.whitePoint = adj.blackPoint + 1
  ;(e.target as HTMLInputElement).value = String(adj.blackPoint)
}
function setWhite(e: Event) {
  const v = Math.round(Number((e.target as HTMLInputElement).value))
  adj.whitePoint = Math.min(255, Math.max(1, v))
  if (adj.blackPoint >= adj.whitePoint) adj.blackPoint = adj.whitePoint - 1
  ;(e.target as HTMLInputElement).value = String(adj.whitePoint)
}
function resetBlack() {
  adj.blackPoint = autoValues().blackPoint
  if (adj.whitePoint <= adj.blackPoint) adj.whitePoint = adj.blackPoint + 1
}
function resetWhite() {
  adj.whitePoint = autoValues().whitePoint
  if (adj.blackPoint >= adj.whitePoint) adj.blackPoint = adj.whitePoint - 1
}
function onInvert() {
  // keep levels sensible after toggling polarity
  Object.assign(adj, autoValues())
}
function auto() {
  Object.assign(adj, autoValues())
}
function reset() {
  if (props.mode === 'batch' && props.base) {
    Object.assign(adj, props.base.adjustments)
    Object.assign(orientation, props.base.orientation)
    return
  }
  Object.assign(adj, DEFAULT_ADJUSTMENTS, autoLevels(centerHist, DEFAULT_ADJUSTMENTS.invert))
  Object.assign(orientation, DEFAULT_ORIENTATION)
}
function currentResult(): EditorResult {
  return { adjustments: { ...adj }, orientation: { ...orientation } }
}
function rotate(dir: 1 | -1) {
  orientation.rotation = ((orientation.rotation + dir * 90 + 360) % 360) as Rotation
}
function flip() {
  orientation.flipH = !orientation.flipH
}

// ---- compare (hold) ----
function compareOn() {
  comparing.value = true
}
function compareOff() {
  comparing.value = false
}
function onCompareKeydown(e: KeyboardEvent) {
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault()
    if (!comparing.value) {
      comparing.value = true
      window.addEventListener('keyup', onWindowKeyup)
    }
  }
}
function onWindowKeyup(e: KeyboardEvent) {
  if (e.key === ' ' || e.key === 'Enter') {
    comparing.value = false
    window.removeEventListener('keyup', onWindowKeyup)
  }
}
function onCompareBlur() {
  comparing.value = false
  window.removeEventListener('keyup', onWindowKeyup)
}

// ---- export ----
let urlTimer: ReturnType<typeof setTimeout> | 0 = 0
let lastUrl = ''

async function makeBlob(): Promise<Blob> {
  const full = toLuminance(
    props.source.bitmap,
    props.source.width,
    props.source.height,
    Infinity,
    MAX_PIXELS,
  )
  return exportBlob(full, buildLut(adj), { ...orientation })
}

async function runExport(action: (blob: Blob) => Promise<void> | void) {
  if (exporting.value) return
  errorMsg.value = ''
  exporting.value = true
  try {
    await nextTick()
    await new Promise<void>((r) => requestAnimationFrame(() => r()))
    const blob = await makeBlob()
    await action(blob)
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return
    errorMsg.value = err instanceof Error ? err.message : 'Export failed'
  } finally {
    exporting.value = false
  }
}

function save() {
  return runExport((blob) => {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = outputFileName(props.source.name)
    document.body.appendChild(a)
    a.click()
    a.remove()
    if (urlTimer) {
      clearTimeout(urlTimer)
      if (lastUrl) URL.revokeObjectURL(lastUrl)
    }
    lastUrl = url
    urlTimer = setTimeout(() => {
      URL.revokeObjectURL(url)
      urlTimer = 0
      lastUrl = ''
    }, 10_000)
  })
}

function share() {
  return runExport(async (blob) => {
    const file = new File([blob], outputFileName(props.source.name), { type: 'image/jpeg' })
    await navigator.share({ files: [file], title: 'Neggy' })
  })
}

const exposureLabel = computed(
  () => `${adj.exposure >= 0 ? '+' : ''}${adj.exposure.toFixed(2)} EV`,
)
</script>

<template>
  <section class="view editor">
    <div class="stage">
      <canvas ref="canvasEl" aria-label="Positive preview" role="img"></canvas>
    </div>

    <div class="panel">
      <canvas ref="histEl" class="hist" width="256" height="64" aria-label="Output histogram" role="img"></canvas>

      <div class="field">
        <label for="ed-invert">Invert</label>
        <input id="ed-invert" v-model="adj.invert" type="checkbox" class="check" @change="onInvert" />
        <span class="value">{{ adj.invert ? 'on' : 'off' }}</span>
      </div>
      <div class="field">
        <label for="ed-black">Black</label>
        <input id="ed-black" type="range" min="0" max="255" step="1" :value="adj.blackPoint" @input="setBlack" @dblclick="resetBlack" />
        <output for="ed-black">{{ adj.blackPoint }}</output>
      </div>
      <div class="field">
        <label for="ed-white">White</label>
        <input id="ed-white" type="range" min="0" max="255" step="1" :value="adj.whitePoint" @input="setWhite" @dblclick="resetWhite" />
        <output for="ed-white">{{ adj.whitePoint }}</output>
      </div>
      <div class="field">
        <label for="ed-gamma">Gamma</label>
        <input id="ed-gamma" v-model.number="adj.gamma" type="range" min="0.2" max="3" step="0.01" @dblclick="adj.gamma = DEFAULT_ADJUSTMENTS.gamma" />
        <output for="ed-gamma">{{ adj.gamma.toFixed(2) }}</output>
      </div>
      <div class="field">
        <label for="ed-contrast">Contrast</label>
        <input id="ed-contrast" v-model.number="adj.contrast" type="range" min="-1" max="1" step="0.01" @dblclick="adj.contrast = DEFAULT_ADJUSTMENTS.contrast" />
        <output for="ed-contrast">{{ adj.contrast.toFixed(2) }}</output>
      </div>
      <div class="field">
        <label for="ed-exposure">Exposure</label>
        <input id="ed-exposure" v-model.number="adj.exposure" type="range" min="-2" max="2" step="0.05" @dblclick="adj.exposure = DEFAULT_ADJUSTMENTS.exposure" />
        <output for="ed-exposure" class="ev">{{ exposureLabel }}</output>
      </div>

      <div class="toolbar">
        <button type="button" class="btn" :disabled="exporting" @click="auto">Auto</button>
        <button type="button" class="btn" :disabled="exporting" @click="reset">Reset</button>
        <button type="button" class="btn" aria-label="Rotate left" :disabled="exporting" @click="rotate(-1)">⟲ Left</button>
        <button type="button" class="btn" aria-label="Rotate right" :disabled="exporting" @click="rotate(1)">Right ⟳</button>
        <button type="button" class="btn" :aria-pressed="orientation.flipH" :disabled="exporting" @click="flip">Flip</button>
        <button
          type="button"
          class="btn compare"
          :aria-pressed="comparing"
          title="Hold to see the original negative"
          @pointerdown="compareOn"
          @pointerup="compareOff"
          @pointerleave="compareOff"
          @pointercancel="compareOff"
          @contextmenu.prevent
          @keydown="onCompareKeydown"
          @blur="onCompareBlur"
        >
          Hold to compare
        </button>
      </div>

      <p v-if="errorMsg" class="error" role="alert">{{ errorMsg }}</p>
      <p v-if="exporting" class="muted" role="status">Processing full-resolution image…</p>

      <div class="toolbar actions" :class="{ sticky: isBatch }">
        <button type="button" class="btn btn-ghost" :disabled="exporting" @click="emit('back')">
          {{ isBatch ? 'Cancel' : 'Back' }}
        </button>
        <template v-if="isBatch">
          <button v-if="canShareFiles" type="button" class="btn" :disabled="exporting" @click="share">
            {{ exporting ? 'Working…' : 'Share this frame' }}
          </button>
          <button type="button" class="btn" :disabled="exporting" @click="save">
            {{ exporting && !canShareFiles ? 'Working…' : 'Save this frame' }}
          </button>
          <button type="button" class="btn" :disabled="exporting" @click="emit('applyAll', currentResult())">
            Apply to all ({{ batchCount }})
          </button>
          <button type="button" class="btn btn-primary" :disabled="exporting" @click="emit('done', currentResult())">
            Done
          </button>
        </template>
        <template v-else>
          <button v-if="canShareFiles" type="button" class="btn btn-primary" :disabled="exporting" @click="share">
            {{ exporting ? 'Working…' : 'Share / Save Image' }}
          </button>
          <button type="button" class="btn" :class="{ 'btn-primary': !canShareFiles }" :disabled="exporting" @click="save">
            {{ exporting && !canShareFiles ? 'Working…' : 'Save' }}
          </button>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.editor {
  flex: 1;
  min-height: 0;
  height: 100%;
}
.editor .stage {
  min-height: 0;
}
.editor .panel {
  overflow-y: auto;
  max-height: 48%;
  flex-shrink: 0;
}
.hist {
  width: 100%;
  height: 64px;
  background: var(--surface-2);
  border-radius: var(--radius-sm);
  color: var(--text-dim);
}
.check {
  width: 22px;
  height: 22px;
  accent-color: var(--accent);
  justify-self: start;
}
.ev {
  white-space: nowrap;
}
.compare {
  touch-action: none;
}
.compare[aria-pressed='true'] {
  background: var(--accent);
  color: var(--accent-contrast);
}
.actions {
  justify-content: flex-end;
  margin-top: auto;
}
.actions.sticky {
  position: sticky;
  bottom: 0;
  background: var(--surface);
  padding: var(--gap) 0 var(--pad);
  margin-bottom: calc(-1 * var(--pad));
  border-top: 1px solid var(--border);
}
.actions .btn-ghost {
  margin-right: auto;
}
.field {
  grid-template-columns: 5.5em 1fr 5em;
}
@media (min-width: 900px) {
  .editor {
    display: grid;
    grid-template-columns: 1fr 340px;
    align-items: stretch;
  }
  .editor .panel {
    max-height: none;
  }
}
</style>
