<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { FRAME_GUIDES, ImageLoadError, captureFrame, guideRect, loadImageFile } from '../lib/image'
import type { FrameGuide, SourceImage } from '../lib/image'
import { ROLL_MAX_PENDING } from '../lib/batch'

const props = withDefaults(
  defineProps<{ roll?: boolean; rollCount?: number; rollPending?: number }>(),
  { roll: false, rollCount: 0, rollPending: 0 },
)
const emit = defineEmits<{
  capture: [source: SourceImage]
  rollCapture: [source: SourceImage]
  rollDone: []
  cancel: []
}>()

const rollMode = ref(props.roll)
const flash = ref(false)
const thumbEl = ref<HTMLCanvasElement | null>(null)
const hasThumb = ref(false)
const THUMB_PX = 96
let flashTimer: ReturnType<typeof setTimeout> | undefined
const rollTotal = computed(() => props.rollCount + props.rollPending)

const videoEl = ref<HTMLVideoElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)

let stream: MediaStream | null = null
let startToken = 0
let unmounted = false

const error = ref('')
const starting = ref(true)
const positive = ref(true)
const guideId = ref<FrameGuide['id']>('full')
const vw = ref(0)
const vh = ref(0)
const devices = ref<MediaDeviceInfo[]>([])
const currentDeviceId = ref<string | null>(null)
const busy = ref(false)

const guide = computed<FrameGuide>(
  () => FRAME_GUIDES.find((g) => g.id === guideId.value) ?? FRAME_GUIDES[0]!,
)
const hasVideoSize = computed(() => vw.value > 0 && vh.value > 0)
const rect = computed(() => guideRect(vw.value, vh.value, guide.value.aspect))
const maskPath = computed(() => {
  const r = rect.value
  return (
    `M0 0H${vw.value}V${vh.value}H0Z` +
    `M${r.x} ${r.y}H${r.x + r.width}V${r.y + r.height}H${r.x}Z`
  )
})
const canSwitch = computed(() => devices.value.length >= 2)
const canShoot = computed(
  () =>
    !error.value &&
    !starting.value &&
    hasVideoSize.value &&
    !busy.value &&
    !(rollMode.value && props.rollPending >= ROLL_MAX_PENDING),
)

function stopStream(): void {
  if (stream) {
    stream.getTracks().forEach((t) => t.stop())
    stream = null
  }
  if (videoEl.value) videoEl.value.srcObject = null
}

function syncSize(): void {
  const v = videoEl.value
  if (!v) return
  vw.value = v.videoWidth
  vh.value = v.videoHeight
}

function describeError(e: unknown): string {
  const name = e instanceof DOMException || e instanceof Error ? e.name : ''
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera permission denied. Allow camera access in your browser settings, or choose a photo instead.'
    case 'NotFoundError':
    case 'OverconstrainedError':
    case 'DevicesNotFoundError':
      return 'No camera found on this device.'
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is in use by another app or could not be started.'
    default:
      return "Couldn't start the camera."
  }
}

async function refreshDevices(): Promise<void> {
  try {
    const all = await navigator.mediaDevices.enumerateDevices()
    devices.value = all.filter((d) => d.kind === 'videoinput')
  } catch {
    devices.value = []
  }
}

async function start(deviceId?: string): Promise<void> {
  const token = ++startToken
  stopStream()
  error.value = ''
  starting.value = true
  vw.value = 0
  vh.value = 0

  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    error.value = 'The camera needs a secure (HTTPS) connection and a browser that supports it.'
    starting.value = false
    return
  }

  const size = { width: { ideal: 4096 }, height: { ideal: 2160 } }
  const video: MediaTrackConstraints = deviceId
    ? { deviceId: { exact: deviceId }, ...size }
    : { facingMode: { ideal: 'environment' }, ...size }

  try {
    const s = await navigator.mediaDevices.getUserMedia({ video, audio: false })
    if (unmounted || token !== startToken) {
      s.getTracks().forEach((t) => t.stop())
      return
    }
    stream = s
    currentDeviceId.value = s.getVideoTracks()[0]?.getSettings().deviceId ?? deviceId ?? null
    await nextTick()
    const v = videoEl.value
    if (v) {
      v.srcObject = s
      try {
        await v.play()
      } catch {
        // autoplay is set; ignore play() interruptions
      }
      syncSize()
    }
    await refreshDevices()
  } catch (e) {
    if (unmounted || token !== startToken) return
    error.value = describeError(e)
  } finally {
    if (token === startToken) starting.value = false
  }
}

function switchCamera(): void {
  if (devices.value.length < 2) return
  const idx = devices.value.findIndex((d) => d.deviceId === currentDeviceId.value)
  const next = devices.value[(idx + 1) % devices.value.length]
  if (next) void start(next.deviceId)
}

function drawThumb(source: SourceImage): void {
  const c = thumbEl.value
  const ctx = c?.getContext('2d')
  if (!c || !ctx) return
  const scale = THUMB_PX / Math.max(source.width, source.height)
  c.width = Math.max(1, Math.round(source.width * scale))
  c.height = Math.max(1, Math.round(source.height * scale))
  ctx.drawImage(source.bitmap, 0, 0, c.width, c.height)
  hasThumb.value = true
}

function emitRoll(source: SourceImage): void {
  try {
    drawThumb(source)
  } catch {
    // thumbnail is cosmetic
  }
  emit('rollCapture', source) // ownership passes to the batch store: do not dispose
  flash.value = true
  clearTimeout(flashTimer)
  flashTimer = setTimeout(() => (flash.value = false), 150)
}

function rollDone(): void {
  stopStream()
  emit('rollDone')
}

function shoot(): void {
  const v = videoEl.value
  if (!v || !canShoot.value) return
  syncSize()
  try {
    const source = captureFrame(v, guideRect(v.videoWidth, v.videoHeight, guide.value.aspect))
    if (rollMode.value) {
      emitRoll(source)
      return
    }
    stopStream()
    emit('capture', source)
  } catch (e) {
    error.value = e instanceof ImageLoadError ? e.message : "Couldn't capture a frame."
  }
}

function cancel(): void {
  stopStream()
  emit('cancel')
}

async function onFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  busy.value = true
  try {
    const source = await loadImageFile(file)
    if (rollMode.value) {
      emitRoll(source)
    } else {
      stopStream()
      emit('capture', source)
    }
  } catch (err) {
    error.value =
      err instanceof ImageLoadError ? err.message : "Couldn't read this image. Try a JPEG or PNG."
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void start()
})

onBeforeUnmount(() => {
  unmounted = true
  clearTimeout(flashTimer)
  startToken++
  stopStream()
})
</script>

<template>
  <section class="view camera">
    <div class="stage" :class="{ flash }">
      <video
        v-show="!error"
        ref="videoEl"
        class="feed"
        :class="{ positive }"
        playsinline
        muted
        autoplay
        @loadedmetadata="syncSize"
        @resize="syncSize"
      ></video>
      <svg
        v-if="!error && hasVideoSize"
        class="overlay"
        :viewBox="`0 0 ${vw} ${vh}`"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        <path :d="maskPath" fill="var(--overlay)" fill-rule="evenodd" />
        <rect
          :x="rect.x"
          :y="rect.y"
          :width="rect.width"
          :height="rect.height"
          fill="none"
          stroke="var(--accent)"
          stroke-width="2"
          vector-effect="non-scaling-stroke"
        />
      </svg>
      <p v-if="starting && !error" class="muted status">Starting camera…</p>
    </div>

    <div v-if="!error" class="toolbar roll-bar">
      <button class="btn" type="button" :aria-pressed="rollMode" @click="rollMode = !rollMode">
        Roll: {{ rollMode ? 'on' : 'off' }}
      </button>
      <template v-if="rollMode">
        <canvas v-show="hasThumb" ref="thumbEl" class="roll-thumb" aria-label="Last capture"></canvas>
        <span class="badge" role="status" aria-live="polite">{{ rollTotal }} captured</span>
        <button
          class="btn btn-primary roll-done"
          type="button"
          :disabled="rollTotal === 0"
          @click="rollDone"
        >
          Done ({{ rollTotal }})
        </button>
      </template>
    </div>

    <div v-if="error" class="panel fallback">
      <p class="error" role="alert">{{ error }}</p>
      <div class="toolbar">
        <button class="btn btn-primary" type="button" :disabled="busy" @click="fileInput?.click()">
          Choose photo instead
        </button>
        <button class="btn" type="button" @click="cancel">Back</button>
        <button v-if="rollMode && rollTotal > 0" class="btn" type="button" @click="rollDone">
          Done ({{ rollTotal }})
        </button>
      </div>
    </div>

    <div v-else class="toolbar bar">
      <button class="btn" type="button" @click="cancel">Back</button>
      <label class="sr-only" for="guide-select">Frame guide</label>
      <select id="guide-select" v-model="guideId" class="btn guide-select">
        <option v-for="g in FRAME_GUIDES" :key="g.id" :value="g.id">{{ g.label }}</option>
      </select>
      <button
        class="btn btn-shutter"
        type="button"
        aria-label="Capture"
        :disabled="!canShoot"
        @click="shoot"
      ></button>
      <button
        class="btn"
        type="button"
        :aria-pressed="positive"
        @click="positive = !positive"
      >
        Positive: {{ positive ? 'on' : 'off' }}
      </button>
      <button
        v-if="canSwitch"
        class="btn btn-icon"
        type="button"
        aria-label="Switch camera"
        title="Switch camera"
        @click="switchCamera"
      >
        &#8635;
      </button>
    </div>

    <input
      ref="fileInput"
      class="sr-only"
      type="file"
      accept="image/*"
      capture="environment"
      tabindex="-1"
      aria-label="Choose photo"
      @change="onFile"
    />
  </section>
</template>

<style scoped>
.camera {
  padding-top: 0;
}
.stage {
  min-height: 0;
}
.feed {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.feed.positive {
  filter: grayscale(1) invert(1);
}
.overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.status {
  position: absolute;
  margin: 0;
}
.bar {
  justify-content: space-between;
  flex-wrap: nowrap;
}
.guide-select {
  width: auto;
  max-width: 7em;
}
.roll-bar {
  flex-wrap: nowrap;
}
.roll-thumb {
  height: 44px;
  max-width: 64px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: #000;
  object-fit: contain;
}
.roll-done {
  margin-left: auto;
}
.stage.flash::after {
  content: '';
  position: absolute;
  inset: 0;
  background: #fff;
  opacity: 0.55;
  pointer-events: none;
  animation: roll-flash 150ms ease-out forwards;
}
@keyframes roll-flash {
  to {
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .stage.flash::after {
    animation: none;
    opacity: 0.25;
  }
}
@media (max-width: 480px) {
  .bar {
    flex-wrap: wrap;
    justify-content: center;
  }
}
</style>
