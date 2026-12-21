import { readdir, readFile, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { zipSync } from 'fflate'

async function collect(path, zipPath, entries) {
  const children = await readdir(path, { withFileTypes: true })
  for (const child of children) {
    const file = join(path, child.name)
    const name = zipPath + child.name
    if (['src/generated', 'public/licenses/application-source.zip', 'public/licenses/THIRD_PARTY_LICENSES.md'].includes(name)) continue
    if (child.isDirectory()) await collect(file, name + '/', entries)
    if (child.isFile()) entries[name] = await readFile(file)
  }
}

const source = Object.create(null)
for (const name of ['index.html', 'vite.config.js', 'package.json', 'package-lock.json', '.gitignore', 'README.md', 'LICENSE', 'THIRD_PARTY_LICENSES.md']) {
  source[name] = await readFile(name)
}
for (const folder of ['src', 'scripts', 'public']) await collect(folder, folder + '/', source)
await writeFile('public/licenses/application-source.zip', zipSync(source, { level: 6 }))

const build = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], { stdio: 'inherit' })
if (build.error) throw build.error
if (build.status !== 0) process.exit(build.status || 1)

const website = Object.create(null)
await collect('dist', '', website)
await writeFile('audio-split-compress.zip', zipSync(website, { level: 6 }))
console.log('audio-split-compress.zip')