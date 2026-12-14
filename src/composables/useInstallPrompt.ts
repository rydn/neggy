import { computed, onBeforeUnmount, shallowRef } from 'vue'
import type { Ref } from 'vue'

export function useInstallPrompt(): {
  canInstall: Readonly<Ref<boolean>>
  install: () => Promise<void>
} {
  const deferred = shallowRef<BeforeInstallPromptEvent | null>(null)

  function onBeforeInstallPrompt(e: BeforeInstallPromptEvent) {
    e.preventDefault()
    deferred.value = e
  }
  function onInstalled() {
    deferred.value = null
  }

  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)
  window.addEventListener('appinstalled', onInstalled)
  onBeforeUnmount(() => {
    window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
    window.removeEventListener('appinstalled', onInstalled)
  })

  async function install(): Promise<void> {
    const e = deferred.value
    if (!e) return
    deferred.value = null // a prompt event can only be used once
    await e.prompt()
    await e.userChoice
  }

  return { canInstall: computed(() => deferred.value !== null), install }
}
