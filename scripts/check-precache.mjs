// Post-build guard: dist/sw.js must precache each URL exactly once and include
// index.html, manifest.webmanifest and every manifest icon. A duplicate entry
// makes workbox throw at SW startup, silently disabling offline support.
import { readFileSync } from 'node:fs'

const dist = process.argv[2] ?? 'dist'
const sw = readFileSync(`${dist}/sw.js`, 'utf8')
const urls = [...sw.matchAll(/url:\s*"([^"]+)"/g)].map((m) => m[1])
const errors = []

const seen = new Set()
for (const u of urls) {
  if (seen.has(u)) errors.push(`duplicate precache entry: ${u}`)
  seen.add(u)
}

const manifest = JSON.parse(readFileSync(`${dist}/manifest.webmanifest`, 'utf8'))
const required = ['index.html', 'manifest.webmanifest', ...(manifest.icons ?? []).map((i) => i.src.replace(/^\.?\//, ''))]
for (const r of required) if (!seen.has(r)) errors.push(`missing from precache: ${r}`)

if (errors.length) {
  console.error('check-precache failed:\n  ' + errors.join('\n  '))
  process.exit(1)
}
console.log(`check-precache ok: ${urls.length} entries, no duplicates`)
