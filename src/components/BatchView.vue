<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import BatchThumb from './BatchThumb.vue'
import { useBatch } from '../composables/useBatch'
import { canShareFiles } from '../lib/batch'
import { DEFAULT_ADJUSTMENTS } from '../lib/negative'
import type { Rotation } from '../lib/negative'

defineProps<{ error?: string }>()
const emit = defineEmits<{ edit: [id: string]; openCamera: []; back: [] }>()

const store = useBatch()
const { items, settings, roll, count, adding, exportState, output } = store

const locked = computed(() => exportState.status === 'running')
const canShare = canShareFiles()
const canCamera =
  typeof window !== 'undefined' &&
  window.isSecureContext &&
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices?.getUserMedia

const pickEl = ref<HTMLInputElement | null>(null)
const captureEl = ref<HTMLInputElement | null>(null)

function onPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length) void store.addFiles(files)
}

function addFromCamera() {
  if (canCamera) emit('openCamera')
  else captureEl.value?.click()
}

// ---- shared levels (only when per-frame auto is off) ----
const levels = computed(() => settings.levels ?? roll.value)

function setBlack(e: Event) {
  const input = e.target as HTMLInputElement
  const v = Math.min(254, Math.max(0, Math.round(Number(input.value))))
  const white = Math.max(levels.value.whitePoint, v + 1)
  settings.levels = { blackPoint: v, whitePoint: white }
  input.value = String(v)
}
function setWhite(e: Event) {
  const input = e.target as HTMLInputElement
  const v = Math.min(255, Math.max(1, Math.round(Number(input.value))))
  const black = Math.min(levels.value.blackPoint, v - 1)
  settings.levels = { blackPoint: black, whitePoint: v }
  input.value = String(v)
}
function autoLevelsShared() {
  settings.levels = null
}

function rotate(dir: 1 | -1) {
  settings.orientation.rotation = ((settings.orientation.rotation + dir * 90 + 360) % 360) as Rotation
}
function flip() {
  settings.orientation.flipH = !settings.orientation.flipH
}

const exposureLabel = computed(
  () => `${settings.exposure >= 0 ? '+' : ''}${settings.exposure.toFixed(2)} EV`,
)

// ---- adding progress ----
const addLabel = computed(
  () => `Adding ${Math.min(adding.done + 1, adding.total)} of ${adding.total}…`,
)

// ---- export ----
const progressLabel = computed(() => {
  const s = exportState
  const engine = s.engine ? ` (${s.engine === 'worker' ? 'worker' : 'main thread'})` : ''
  return `Processing ${Math.min(s.done + 1, s.total)} of ${s.total}${engine}`
})

const shareLabels = computed(() => {
  const out = output.value
  if (!out || out.mode !== 'share') return []
  let start = 1
  return out.chunks.map((files, i) => {
    const end = start + files.length - 1
    const label = start === end ? `Share ${start}` : `Share ${start}–${end}`
    start = end + 1
    return { label, shared: out.shared[i] === true }
  })
})

const exportedCount = computed(() => {
  const out = output.value
  return out?.mode === 'share' ? out.chunks.reduce((n, c) => n + c.length, 0) : 0
})

// ---- clear (two taps) ----
const confirmClear = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | 0 = 0

function onClear() {
  if (!confirmClear.value) {
    confirmClear.value = true
    confirmTimer = setTimeout(() => {
      confirmClear.value = false
      confirmTimer = 0
    }, 3000)
    return
  }
  if (confirmTimer) clearTimeout(confirmTimer)
  confirmTimer = 0
  confirmClear.value = false
  store.clear()
}

onBeforeUnmount(() => {
  if (confirmTimer) clearTimeout(confirmTimer)
})
</script>

<template>
  <section class="view batch">
    <div class="batch-grid" role="list" aria-label="Batch frames">
      <p v-if="count === 0" class="batch-empty muted">
        {{ adding.active ? 'Reading your photos…' : 'No negatives yet. Add photos or shoot a roll.' }}
      </p>
      <div v-for="(item, i) in items" :key="item.id" class="batch-tile" role="listitem">
        <button
          type="button"
          class="tile-edit"
          :disabled="locked"
          :aria-label="`Edit frame ${i + 1}: ${item.name}`"
          @click="emit('edit', item.id)"
        >
          <BatchThumb :item="item" :result="store.effective(item)" />
          <span class="tile-num">{{ i + 1 }}</span>
          <span v-if="item.override" class="badge tile-badge">Edited</span>
        </button>
        <button
          type="button"
          class="tile-remove"
          :disabled="locked"
          :aria-label="`Remove ${item.name}`"
          @click="store.remove(item.id)"
        >
          ×
        </button>
      </div>
    </div>

    <div class="panel batch-panel">
      <div class="toolbar head">
        <button type="button" class="btn btn-ghost" @click="emit('back')">Back</button>
        <strong class="count">{{ count }} {{ count === 1 ? 'frame' : 'frames' }}</strong>
        <button
          type="button"
          class="btn btn-ghost clear"
          :class="{ confirm: confirmClear }"
          :disabled="locked || count === 0"
          @click="onClear"
        >
          {{ confirmClear ? 'Tap again to clear' : 'Clear all' }}
        </button>
      </div>

      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <div v-if="adding.active" class="stack" role="status">
        <progress class="progress" :value="adding.done" :max="adding.total"></progress>
        <span class="muted">{{ addLabel }}</span>
      </div>
      <div v-if="adding.errors.length" class="error" role="alert">
        <ul class="list">
          <li v-for="(msg, i) in adding.errors" :key="i">{{ msg }}</li>
        </ul>
        <button type="button" class="btn btn-ghost small" @click="store.dismissAddErrors()">
          Dismiss
        </button>
      </div>

      <div class="toolbar">
        <button type="button" class="btn" :disabled="locked" @click="pickEl?.click()">Add photos</button>
        <button type="button" class="btn" :disabled="locked" @click="addFromCamera">Add from camera</button>
        <input ref="pickEl" class="sr-only" type="file" accept="image/*" multiple tabindex="-1" aria-hidden="true" @change="onPicked" />
        <input ref="captureEl" class="sr-only" type="file" accept="image/*" capture="environment" tabindex="-1" aria-hidden="true" @change="onPicked" />
      </div>

      <fieldset class="controls" :disabled="locked">
        <legend class="sr-only">Shared adjustments</legend>
        <div class="field">
          <label for="bt-invert">Invert</label>
          <input id="bt-invert" v-model="settings.invert" type="checkbox" class="check" />
          <span class="value">{{ settings.invert ? 'on' : 'off' }}</span>
        </div>
        <div class="field">
          <label for="bt-auto">Per-frame auto</label>
          <input id="bt-auto" v-model="settings.perFrameAuto" type="checkbox" class="check" />
          <span class="value">{{ settings.perFrameAuto ? 'on' : 'roll' }}</span>
        </div>
        <template v-if="!settings.perFrameAuto">
          <div class="field">
            <label for="bt-black">Black</label>
            <input id="bt-black" type="range" min="0" max="255" step="1" :value="levels.blackPoint" @input="setBlack" />
            <output for="bt-black">{{ levels.blackPoint }}</output>
          </div>
          <div class="field">
            <label for="bt-white">White</label>
            <input id="bt-white" type="range" min="0" max="255" step="1" :value="levels.whitePoint" @input="setWhite" />
            <output for="bt-white">{{ levels.whitePoint }}</output>
          </div>
          <div class="toolbar">
            <button type="button" class="btn small" :disabled="settings.levels === null" @click="autoLevelsShared">
              Auto (whole roll)
            </button>
          </div>
        </template>
        <div class="field">
          <label for="bt-gamma">Gamma</label>
          <input id="bt-gamma" v-model.number="settings.gamma" type="range" min="0.2" max="3" step="0.01" @dblclick="settings.gamma = DEFAULT_ADJUSTMENTS.gamma" />
          <output for="bt-gamma">{{ settings.gamma.toFixed(2) }}</output>
        </div>
        <div class="field">
          <label for="bt-contrast">Contrast</label>
          <input id="bt-contrast" v-model.number="settings.contrast" type="range" min="-1" max="1" step="0.01" @dblclick="settings.contrast = DEFAULT_ADJUSTMENTS.contrast" />
          <output for="bt-contrast">{{ settings.contrast.toFixed(2) }}</output>
        </div>
        <div class="field">
          <label for="bt-exposure">Exposure</label>
          <input id="bt-exposure" v-model.number="settings.exposure" type="range" min="-2" max="2" step="0.05" @dblclick="settings.exposure = DEFAULT_ADJUSTMENTS.exposure" />
          <output for="bt-exposure" class="ev">{{ exposureLabel }}</output>
        </div>
        <div class="toolbar">
          <button type="button" class="btn" aria-label="Rotate all left" @click="rotate(-1)">⟲ Left</button>
          <button type="button" class="btn" aria-label="Rotate all right" @click="rotate(1)">Right ⟳</button>
          <button type="button" class="btn" :aria-pressed="settings.orientation.flipH" @click="flip">Flip</button>
        </div>
      </fieldset>

      <div class="export" aria-live="polite">
        <template v-if="exportState.status === 'running'">
          <progress class="progress" :value="exportState.done" :max="exportState.total"></progress>
          <span class="muted">{{ progressLabel }}</span>
          <div class="toolbar">
            <button type="button" class="btn" @click="store.cancelExport()">Cancel</button>
          </div>
        </template>

        <template v-else-if="exportState.status === 'ready'">
          <template v-if="output?.mode === 'share'">
            <span class="muted">{{ exportedCount }} photos ready.</span>
            <div class="toolbar">
              <button
                v-for="(s, i) in shareLabels"
                :key="i"
                type="button"
                class="btn"
                :class="{ 'btn-primary': !s.shared }"
                @click="store.shareChunk(i)"
              >
                {{ s.shared ? 'Shared ✓' : s.label }}
              </button>
            </div>
          </template>
          <template v-else-if="output?.mode === 'zip'">
            <span class="muted">ZIP ready: {{ output.name }}</span>
            <div class="toolbar">
              <button type="button" class="btn btn-primary" @click="store.downloadZip()">Download ZIP again</button>
            </div>
          </template>
          <p v-if="exportState.error" class="error" role="alert">{{ exportState.error }}</p>
          <ul v-if="exportState.failed.length" class="list error">
            <li v-for="f in exportState.failed" :key="f.id">{{ f.name }}: {{ f.message }}</li>
          </ul>
          <div class="toolbar">
            <button type="button" class="btn btn-ghost" @click="store.dismissExport()">Done</button>
          </div>
        </template>

        <template v-else-if="exportState.status === 'cancelled' || exportState.status === 'error'">
          <p v-if="exportState.status === 'cancelled'" class="muted">Export cancelled.</p>
          <p v-else class="error" role="alert">{{ exportState.error }}</p>
          <ul v-if="exportState.failed.length" class="list error">
            <li v-for="f in exportState.failed" :key="f.id">{{ f.name }}: {{ f.message }}</li>
          </ul>
          <div class="toolbar">
            <button type="button" class="btn btn-ghost" @click="store.dismissExport()">Done</button>
          </div>
        </template>

        <div v-else class="toolbar">
          <button
            v-if="canShare"
            type="button"
            class="btn btn-primary"
            :disabled="count === 0"
            @click="store.startExport('share')"
          >
            Share {{ count }} {{ count === 1 ? 'photo' : 'photos' }}
          </button>
          <button
            type="button"
            class="btn"
            :class="{ 'btn-primary': !canShare }"
            :disabled="count === 0"
            @click="store.startExport('zip')"
          >
            Download ZIP
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.batch {
  flex: 1;
  min-height: 0;
}
.batch-grid {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  grid-auto-rows: min-content;
  gap: 8px;
  align-content: start;
  padding: 2px;
}
.batch-empty {
  grid-column: 1 / -1;
  text-align: center;
  margin: 24px 0;
}
.batch-tile {
  position: relative;
  aspect-ratio: 1;
  background: #000;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  overflow: hidden;
}
.tile-edit {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.tile-num {
  position: absolute;
  left: 6px;
  top: 4px;
  font-size: 0.75rem;
  font-family: var(--mono);
  color: var(--text);
  text-shadow: 0 0 3px #000, 0 0 3px #000;
}
.tile-badge {
  position: absolute;
  left: 6px;
  bottom: 6px;
}
.tile-remove {
  position: absolute;
  top: 0;
  right: 0;
  width: var(--tap);
  height: var(--tap);
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font-size: 1.4rem;
  line-height: 1;
  cursor: pointer;
  text-shadow: 0 0 4px #000, 0 0 4px #000;
}
.tile-remove:disabled,
.tile-edit:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}
.batch-panel {
  overflow-y: auto;
  max-height: 48%;
  flex-shrink: 0;
}
.head {
  justify-content: space-between;
  flex-wrap: nowrap;
}
.count {
  font-variant-numeric: tabular-nums;
}
.clear.confirm {
  color: var(--danger);
  border-color: var(--danger);
}
.stack {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.controls {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--gap);
}
.controls:disabled {
  opacity: 0.6;
}
.field {
  grid-template-columns: 7.5em 1fr 5em;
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
.export {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.small {
  min-height: 36px;
  font-size: 0.875rem;
}
.list {
  margin: 0 0 8px;
  padding-left: 18px;
  font-size: 0.875rem;
  overflow-wrap: anywhere;
}
ul.list.error {
  padding-left: 30px;
}
@media (min-width: 900px) {
  .batch {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 340px;
    grid-template-rows: minmax(0, 1fr);
    align-items: stretch;
  }
  .batch-panel {
    max-height: none;
  }
}
</style>
