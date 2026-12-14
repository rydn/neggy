<script setup lang="ts">
import { useRegisterSW } from 'virtual:pwa-register/vue'

const { needRefresh, offlineReady, updateServiceWorker } = useRegisterSW({
  onRegisteredSW(_url, r) {
    if (r) {
      setInterval(() => {
        if (r.installing || !navigator.onLine) return
        r.update().catch(() => {})
      }, 3_600_000)
    }
  },
})
</script>

<template>
  <div v-if="offlineReady || needRefresh" class="toast" role="status">
    <template v-if="needRefresh">
      <span>Update available</span>
      <button type="button" class="btn btn-primary" @click="updateServiceWorker()">Reload</button>
      <button type="button" class="btn btn-ghost" @click="needRefresh = false">Later</button>
    </template>
    <template v-else>
      <span>Ready to work offline</span>
      <button type="button" class="btn btn-ghost" @click="offlineReady = false">OK</button>
    </template>
  </div>
</template>
