import { readFile, writeFile } from 'node:fs/promises'
const text = process.argv[2]
if (!/^[1-9][0-9]{3,9}$/.test(text || '')) {
  console.error('Usage: node scripts/set-app-id.mjs YOUR_ZEPP_APP_ID')
  process.exit(1)
}
const file = new URL('../app.json', import.meta.url)
const manifest = JSON.parse(await readFile(file, 'utf8'))
manifest.app.appId = Number(text)
await writeFile(file, JSON.stringify(manifest, null, 2) + '\n')
console.log('Zepp app ID updated. Rebuild the watch app.')
