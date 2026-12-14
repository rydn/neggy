<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ImageLoadError, loadImageFile } from '../lib/image'
import type { SourceImage } from '../lib/image'

withDefaults(defineProps<{ batchCount?: number }>(), { batchCount: 0 })
const emit = defineEmits<{
  pick: [source: SourceImage]
  pickMany: [files: File[]]
  openCamera: [roll: boolean]
  openBatch: []
}>()

const canUseCamera = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia

const uploadInput = ref<HTMLInputElement | null>(null)
const cameraInput = ref<HTMLInputElement | null>(null)
const busy = ref(false)
const error = ref('')
const dragover = ref(false)
let dragDepth = 0

async function handleFile(file: File | undefined | null): Promise<void> {
  if (!file || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const source = await loadImageFile(file)
    emit('pick', source)
  } catch (e) {
    error.value =
      e instanceof ImageLoadError ? e.message : "Couldn't read this image. Try a JPEG or PNG."
  } finally {
    busy.value = false
  }
}

// One file keeps the single-editor flow; several go to the batch (no decoding here).
async function handleFiles(list: FileList | null | undefined): Promise<void> {
  const files = Array.from(list ?? [])
  if (files.length === 0 || busy.value) return
  if (files.length === 1) {
    await handleFile(files[0])
    return
  }
  error.value = ''
  emit('pickMany', files)
}

async function onInput(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length === 1) await handleFile(files[0])
  else if (files.length > 1 && !busy.value) {
    error.value = ''
    emit('pickMany', files)
  }
}

function onCamera(): void {
  error.value = ''
  if (canUseCamera) {
    emit('openCamera', false)
  } else {
    cameraInput.value?.click()
  }
}

function hasFiles(e: DragEvent): boolean {
  return !!e.dataTransfer?.types?.includes('Files')
}
function onDragEnter(e: DragEvent): void {
  if (!hasFiles(e)) return
  e.preventDefault()
  dragDepth++
  dragover.value = true
}
function onDragOver(e: DragEvent): void {
  if (hasFiles(e)) e.preventDefault()
}
function onDragLeave(e: DragEvent): void {
  if (!hasFiles(e)) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) dragover.value = false
}
async function onDrop(e: DragEvent): Promise<void> {
  if (!hasFiles(e)) return
  e.preventDefault()
  dragDepth = 0
  dragover.value = false
  await handleFiles(e.dataTransfer?.files)
}

// Listen on the window so a drop works anywhere, not just inside the centred column.
onMounted(() => {
  window.addEventListener('dragenter', onDragEnter)
  window.addEventListener('dragover', onDragOver)
  window.addEventListener('dragleave', onDragLeave)
  window.addEventListener('drop', onDrop)
})
onBeforeUnmount(() => {
  window.removeEventListener('dragenter', onDragEnter)
  window.removeEventListener('dragover', onDragOver)
  window.removeEventListener('dragleave', onDragLeave)
  window.removeEventListener('drop', onDrop)
})
</script>

<template>
  <section
    class="view home"
    :class="{ 'is-dragover': dragover }"
  >
    <div class="panel intro">
      <h2>Turn a negative into a positive</h2>
      <p class="muted">
        Backlight the negative on a light box or a bright screen, fill the frame with it and keep
        it flat. Then capture it with the camera or upload a photo or scan.
      </p>
    </div>

    <div class="toolbar actions">
      <button class="btn btn-primary" type="button" :disabled="busy" @click="uploadInput?.click()">
        {{ busy ? 'Opening…' : 'Upload negatives' }}
      </button>
      <button class="btn" type="button" :disabled="busy" @click="onCamera">Use camera</button>
      <button
        v-if="canUseCamera"
        class="btn"
        type="button"
        :disabled="busy"
        @click="emit('openCamera', true)"
      >
        Shoot a roll
      </button>
      <button
        v-if="batchCount > 0"
        class="btn"
        type="button"
        :disabled="busy"
        @click="emit('openBatch')"
      >
        Continue batch ({{ batchCount }})
      </button>
    </div>

    <p class="muted drop-hint">Or drop images anywhere on this page.</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <input
      ref="uploadInput"
      class="sr-only"
      type="file"
      accept="image/*"
      multiple
      tabindex="-1"
      aria-label="Upload negatives"
      @change="onInput"
    />
    <input
      ref="cameraInput"
      class="sr-only"
      type="file"
      accept="image/*"
      capture="environment"
      tabindex="-1"
      aria-label="Take photo with system camera"
      @change="onInput"
    />
  </section>
</template>

<style scoped>
.home {
  justify-content: center;
  max-width: 560px;
  width: 100%;
  margin: 0 auto;
}
.intro h2 {
  margin: 0;
  font-size: 1.25rem;
}
.intro p {
  margin: 0;
}
.actions .btn {
  flex: 1 1 160px;
}
.drop-hint {
  margin: 0;
  text-align: center;
  font-size: 0.875rem;
}
</style>
