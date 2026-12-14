<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { EditorResult } from '../lib/batch'
import { buildLut, renderToCanvas } from '../lib/negative'
import type { BatchItem } from '../composables/useBatch'

const props = defineProps<{ item: BatchItem; result: EditorResult }>()

const canvasEl = ref<HTMLCanvasElement | null>(null)
let raf = 0
let unmounted = false

function schedule() {
  if (raf || unmounted) return
  raf = requestAnimationFrame(() => {
    raf = 0
    const canvas = canvasEl.value
    if (!canvas || unmounted) return
    renderToCanvas(
      props.item.thumb,
      buildLut(props.result.adjustments),
      canvas,
      props.result.orientation,
    )
  })
}

// The parent builds a fresh result object on every render, so compare by value.
watch([() => props.item.thumb, () => JSON.stringify(props.result)], schedule)
onMounted(schedule)
onBeforeUnmount(() => {
  unmounted = true
  if (raf) cancelAnimationFrame(raf)
  raf = 0
  if (canvasEl.value) {
    canvasEl.value.width = 0
    canvasEl.value.height = 0
  }
})
</script>

<template>
  <canvas ref="canvasEl" class="batch-thumb" role="img" :aria-label="item.name"></canvas>
</template>

<style scoped>
.batch-thumb {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
</style>
