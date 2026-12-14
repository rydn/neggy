import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  // GitHub Pages serves the project site from /<repo>/; CI sets BASE_PATH=/neggy/.
  base: process.env.BASE_PATH ?? '/',
  plugins: [
    vue(),
    // Camera access needs a secure context; `npm run dev:phone` sets HTTPS=1.
    ...(process.env.HTTPS ? [basicSsl()] : []),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false, // UpdateToast's useRegisterSW registers the service worker
      pwaAssets: {
        image: 'public/logo.svg',
        preset: 'minimal-2023',
        overrideManifestIcons: true,
        includeHtmlHeadLinks: true,
        injectThemeColor: true,
      },
      manifest: {
        name: 'Neggy',
        short_name: 'Neggy',
        description: 'Turn black-and-white film negatives into positives, offline.',
        theme_color: '#111111',
        background_color: '#111111',
        display: 'standalone',
        orientation: 'any',
        start_url: '.',
        scope: '.',
        categories: ['photo', 'utilities'],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico}'],
        cleanupOutdatedCaches: true,
        navigateFallback: 'index.html',
      },
      devOptions: { enabled: false },
    }),
  ],
})
