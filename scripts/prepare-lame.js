import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

// Equivalent upstream edits: set gfp.out_samplerate = samplerate in src/js/index.js,
// and use LAME quality level 5 for browser processing.
const input = fileURLToPath(import.meta.resolve('@breezystack/lamejs'))
const original = await readFile(input, 'utf8')
const find = 'R.in_samplerate = Z, R.brate = X, R.mode = lr.STEREO, R.quality = 3,'
const replacement = 'R.in_samplerate = Z, R.out_samplerate = Z, R.brate = X, R.mode = lr.STEREO, R.quality = 5,'
if (original.split(find).length !== 2) throw new Error('Unexpected LAME module. Review the source patch before updating.')
const folder = new URL('../src/generated/', import.meta.url)
await mkdir(folder, { recursive: true })
await writeFile(new URL('lamejs.js', folder),
  '// Modified by First Success G.K. in 2026. See licenses/THIRD_PARTY_LICENSES.md.\n' + original.replace(find, replacement))
await copyFile(new URL('../THIRD_PARTY_LICENSES.md', import.meta.url), new URL('../public/licenses/THIRD_PARTY_LICENSES.md', import.meta.url))