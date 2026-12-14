<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import HomeView from './components/HomeView.vue'
import CameraView from './components/CameraView.vue'
import EditorView from './components/EditorView.vue'
import BatchView from './components/BatchView.vue'
import UpdateToast from './components/UpdateToast.vue'
import { useInstallPrompt } from './composables/useInstallPrompt'
import { useBatch } from './composables/useBatch'
import type { EditorResult } from './lib/batch'
import { loadImageFile } from './lib/image'
import type { SourceImage } from './lib/image'

type View = 'home' | 'camera' | 'edit' | 'batch' | 'batch-edit'

const view = ref<View>('home')
const source = shallowRef<SourceImage | null>(null)
const mainEl = ref<HTMLElement | null>(null)
const cameraRoll = ref(false)
const editId = ref<string | null>(null)
const editError = ref('')
const { canInstall, install } = useInstallPrompt()
const batch = useBatch()
const { count, pendingCaptures } = batch

const editItem = computed(() => (editId.value ? batch.getItem(editId.value) : undefined))

function setSource(s: SourceImage) {
  source.value?.dispose?.()
  source.value = s
  view.value = 'edit'
}

function onBack() {
  source.value?.dispose?.()
  source.value = null
  view.value = 'home'
}

function onPickMany(files: File[]) {
  void batch.addFiles(files)
  editError.value = ''
  view.value = 'batch'
}

function openCamera(roll: boolean) {
  cameraRoll.value = roll
  view.value = 'camera'
}

function openBatch() {
  editError.value = ''
  view.value = 'batch'
}

function onCameraCancel() {
  view.value = cameraRoll.value && count.value > 0 ? 'batch' : 'home'
}

let opening = false
async function openFrame(id: string) {
  const item = batch.getItem(id)
  if (!item || opening) return
  opening = true
  editError.value = ''
  try {
    const src = await loadImageFile(item.file)
    source.value?.dispose?.()
    source.value = src
    editId.value = id
    view.value = 'batch-edit'
  } catch (e) {
    editError.value = e instanceof Error ? e.message : "Couldn't open this frame."
  } finally {
    opening = false
  }
}

function closeFrame() {
  source.value?.dispose?.()
  source.value = null
  editId.value = null
  view.value = 'batch'
}

function onFrameDone(result: EditorResult) {
  if (editId.value) batch.setResult(editId.value, result)
  closeFrame()
}

function onFrameApplyAll(result: EditorResult) {
  if (editId.value) batch.applyToAll(editId.value, result)
  closeFrame()
}

// The focused control is unmounted on a view change, so move focus to <main>.
watch(view, () => nextTick(() => mainEl.value?.focus()))
</script>

<template>
  <header class="app-header">
    <h1>Neggy</h1>
    <button v-if="canInstall" type="button" class="btn btn-ghost" @click="install">Install</button>
  </header>
  <main ref="mainEl" class="app-main" tabindex="-1">
    <HomeView
      v-if="view === 'home'"
      :batch-count="count"
      @pick="setSource"
      @pick-many="onPickMany"
      @open-camera="openCamera"
      @open-batch="openBatch"
    />
    <CameraView
      v-else-if="view === 'camera'"
      :roll="cameraRoll"
      :roll-count="count"
      :roll-pending="pendingCaptures"
      @capture="setSource"
      @roll-capture="(s) => void batch.addCapture(s)"
      @roll-done="view = 'batch'"
      @cancel="onCameraCancel"
    />
    <EditorView
      v-else-if="view === 'edit' && source"
      :key="source.name"
      :source="source"
      @back="onBack"
    />
    <BatchView
      v-else-if="view === 'batch'"
      :error="editError"
      @edit="openFrame"
      @open-camera="openCamera(true)"
      @back="view = 'home'"
    />
    <EditorView
      v-else-if="view === 'batch-edit' && source && editItem"
      :key="editItem.id"
      :source="source"
      mode="batch"
      :initial="batch.effective(editItem)"
      :base="batch.base(editItem)"
      :batch-count="count"
      @back="closeFrame"
      @done="onFrameDone"
      @apply-all="onFrameApplyAll"
    />
  </main>
  <UpdateToast />
</template>

<style scoped>
.app-main:focus {
  outline: none;
}
</style>
