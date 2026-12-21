import './style.css'
import { Zip, ZipPassThrough } from 'fflate'
import { languages, words } from './i18n.js'

const el = id => document.getElementById(id)
const published = false
const mobile = /iPhone|iPad|Android/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const param = new URLSearchParams(location.search).get('lang')
const browser = navigator.language.split('-')[0]
let lang = languages.includes(param) ? param : languages.includes(browser) ? browser : 'ja'
const t = key => words[lang][key] ?? words[lang].unknown

let file, info, worker, busy, output, status, zipState, cachedZip, zipToken
let urls = []
let startedAt = 0
let metadataRead
const mode = el('mode')
const minutes = el('minutes')
const bitrate = el('bitrate')

function node(tag, value, className) {
  const item = document.createElement(tag)
  item.textContent = value
  if (className) item.className = className
  return item
}
const number = (n, digits = 0) => Number.isFinite(n) ? new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(n) : t('unknown')
function size(n) {
  if (n >= 1000000) return number(n / 1000000, 2) + ' MB'
  if (n >= 1000) return number(n / 1000, 2) + ' kB'
  return number(n) + ' B'
}
function time(n) {
  const ms = Math.round(n * 1000)
  const sec = Math.floor(ms / 1000)
  const pad = value => String(value).padStart(2, '0')
  return pad(Math.floor(sec / 3600)) + ':' + pad(Math.floor(sec / 60) % 60) + ':' + pad(sec % 60) +
    (ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : '')
}
function metrics(id, pairs) {
  el(id).replaceChildren(...pairs.map(([key, value]) => {
    const div = node('div', '')
    div.append(node('dt', t(key)), node('dd', value))
    return div
  }))
}
const savings = (before, after) => number(100 * (1 - after / before), 1) + '%'
const maximum = () => mode.value === 'compress' ? 0 : Number(minutes.value) * 60 - 1
const valid = () => mode.value === 'compress' || (minutes.value !== '' && minutes.validity.valid)

function renderInfo() {
  el('selected').hidden = !file
  el('selected').textContent = file?.name ?? ''
  el('info').hidden = !info
  if (!info) return
  metrics('info', [
    ['name', file.name], ['format', info.format.toUpperCase()], ['codec', info.codec], ['size', size(file.size)],
    ['duration', time(info.duration)], ['avg', number(file.size * 8 / 1000 / info.duration, 1) + ' kbps'],
    ['rate', info.rate ? number(info.rate) + ' Hz' : t('unknown')], ['channels', number(info.channels)]
  ])
}
function renderSettings() {
  mode.querySelector('[value="split"]').disabled = !!info?.splitUnavailable
  el('start').disabled = !!busy || !info || !valid() || (mode.value === 'split' && info.splitUnavailable)
  el('choose').disabled = !!busy
  mode.disabled = !!busy
  el('bitrate-field').hidden = mode.value === 'split'
  bitrate.disabled = !!busy || mode.value === 'split'
  el('minutes-field').hidden = mode.value === 'compress'
  el('presets').hidden = mode.value === 'compress'
  minutes.disabled = !!busy || mode.value === 'compress'
  el('presets').querySelectorAll('button').forEach(button => { button.disabled = !!busy })
  el('mode-note').textContent = t(info?.splitUnavailable ? 'mp3NativeOnly' : mode.value === 'split' ? 'splitNote' : 'compressNote')
  el('estimate-box').hidden = !info || !valid()
  if (!info || !valid()) return
  const max = maximum()
  const split = mode.value === 'split'
  const bytes = split ? file.size : Number(bitrate.value) * 125 * info.duration
  const interval = max ? Math.min(info.duration, max - (split ? 0 : 0.12)) : info.duration
  const per = bytes * interval / info.duration
  metrics('estimate', [['count', number(Math.ceil(info.duration / interval))], ['perFile', size(per)],
    ['total', size(bytes)], ['saving', savings(file.size, bytes)]])
  el('size-warning').hidden = per <= 20000000
}
function show(key, ratio, count, error = false) {
  status = { key, ratio, count, error }
  renderStatus()
}
function renderStatus() {
  const box = el('status')
  box.hidden = !status
  el('cancel').hidden = !busy
  el('progress').hidden = !busy || !Number.isFinite(status?.ratio)
  if (!status) return
  box.textContent = [t(status.key), Number.isFinite(status.ratio) ? number(Math.floor(status.ratio * 100)) + '%' : '',
    status.count ? t('count') + ' ' + number(status.count) : ''].filter(Boolean).join(' · ')
  box.toggleAttribute('data-error', Boolean(status.error))
  el('progress').value = status.ratio || 0
}
function locale() {
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang
  document.title = t('title')
  el('language').value = lang
  for (const item of document.querySelectorAll('[data-t]')) item.textContent = t(item.dataset.t)
  el('source-note').textContent = t(published ? 'published' : 'pending')
  el('presets').setAttribute('aria-label', t('presets'))
  for (const button of el('presets').children) button.textContent = button.value + t('minute')
  renderInfo()
  renderSettings()
  renderStatus()
  renderOutput()
}
for (const n of [6, 30, 60, 90, 120]) {
  const button = node('button', '')
  button.type = 'button'
  button.value = n
  button.addEventListener('click', () => { minutes.value = n; renderSettings() })
  el('presets').append(button)
}
el('language').addEventListener('change', event => {
  lang = event.target.value
  const url = new URL(location.href)
  url.searchParams.set('lang', lang)
  history.replaceState(null, '', url)
  locale()
})
el('choose').addEventListener('click', () => el('file').click())
el('file').addEventListener('change', event => {
  selectFile(event.target.files)
  event.target.value = ''
})
const drop = el('drop')
for (const id of ['dragover', 'dragleave', 'drop']) {
  drop.addEventListener(id, event => {
    event.preventDefault()
    drop.classList.toggle('active', id === 'dragover' && !busy)
    if (id === 'drop') selectFile(event.dataTransfer.files)
  })
}
for (const input of [minutes, mode, bitrate]) input.addEventListener('input', renderSettings)

function cleanOutput() {
  zipToken = undefined
  for (const url of urls) URL.revokeObjectURL(url)
  urls = []
  cachedZip = output = zipState = undefined
  el('outputs').replaceChildren()
  renderOutput()
}
function stop() {
  metadataRead?.abort()
  worker?.terminate()
  worker = busy = undefined
  renderSettings()
}
function createWorker() {
  try {
    const active = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
    worker = active
    active.onerror = () => {
      if (worker !== active) return
      stop()
      show('noWorker', undefined, undefined, true)
    }
    active.onmessage = ({ data }) => {
      if (worker !== active) return
      if (data.type === 'info') {
        info = data.info
        if (busy === 'inspect') {
          busy = undefined
          status = file.size >= 100000000 || info.duration > 3600 ? { key: 'large' } : undefined
          renderStatus()
        }
        renderInfo()
        renderSettings()
      }
      if (data.type === 'mp3Diagnostic') {
        const { reason, offset, validFrames, headerHex } = data.diagnostic
        console.warn('[Monja MP3] Frame analysis failed — ' + reason + ' | offset=' + offset +
          ' | validFrames=' + validFrames + ' | headerHex=' + (headerHex ?? 'unavailable'), data.diagnostic)
      }
      if (data.type === 'mp3DecodeDiagnostic') console.warn('[Monja MP3] Streaming decode unavailable', data.diagnostic)
      if (data.type === 'mp3Native') inspectNativeMp3(active, data)
      if (data.type === 'progress') show(busy === 'inspect' ? 'stage' : 'working', data.ratio, data.count)
      if (data.type === 'error') {
        stop()
        show(data.key, undefined, undefined, true)
      }
      if (data.type === 'fallback') decodeFallback(active)
      if (data.type === 'result') {
        setOutput(data.result)
        stop()
        show('done')
      }
    }
    return active
  } catch {
    stop()
    show('noWorker', undefined, undefined, true)
  }
}
function selectFile(files) {
  if (busy || !files?.length) return
  if (files.length !== 1) { show('one', undefined, undefined, true); return }
  stop()
  cleanOutput()
  file = files[0]
  info = undefined
  busy = 'inspect'
  show('stage')
  renderInfo()
  renderSettings()
  createWorker()?.postMessage({ type: 'inspect', input: file })
}

el('settings').addEventListener('submit', event => {
  event.preventDefault()
  if (busy || !info || !valid() || (mode.value === 'split' && info.splitUnavailable)) return
  cleanOutput()
  startedAt = performance.now()
  busy = 'run'
  renderSettings()
  show('working')
  const active = worker ?? createWorker()
  active?.postMessage({ type: 'run', input: file, mode: mode.value, max: maximum(),
    bitrate: Number(bitrate.value), nativeInfo: info.nativeOnly ? info : undefined })
})
el('cancel').addEventListener('click', () => {
  stop()
  cleanOutput()
  show('cancelled')
})

async function inspectNativeMp3(active, { failure, rate, channels }) {
  const controller = new AbortController()
  metadataRead = controller
  const audio = new Audio()
  const url = URL.createObjectURL(file)
  audio.preload = 'metadata'
  let timeout
  try {
    const duration = await new Promise((resolve, reject) => {
      const fail = () => reject(new Error(failure))
      const ready = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) resolve(audio.duration)
      }
      audio.addEventListener('loadedmetadata', ready, { signal: controller.signal })
      audio.addEventListener('durationchange', ready, { signal: controller.signal })
      audio.addEventListener('error', fail, { once: true, signal: controller.signal })
      controller.signal.addEventListener('abort', fail, { once: true })
      timeout = setTimeout(fail, 15000)
      audio.src = url
    })
    if (worker !== active) return
    info = { duration, format: 'mp3', codec: 'MP3', rate, channels, nativeOnly: true, splitUnavailable: true }
    stop()
    status = { key: 'mp3NativeOnly' }
    renderInfo()
    renderStatus()
  } catch {
    if (worker !== active) return
    stop()
    show(failure, undefined, undefined, true)
  } finally {
    clearTimeout(timeout)
    controller.abort()
    if (metadataRead === controller) metadataRead = undefined
    audio.removeAttribute('src')
    audio.load()
    URL.revokeObjectURL(url)
  }
}

async function decodeFallback(active) {
  const Audio = globalThis.OfflineAudioContext
  try {
    if (!Audio) throw new Error('noAudio')
    // Account for the decoded AudioBuffer and transferable PCM copies at once.
    const inputRate = info.format === 'mp3' ? Math.max(24000, info.rate || 48000) : 24000
    const peak = info.duration * (info.channels || 2) * (inputRate + 24000) * 4 + file.size * 2
    const budget = (mobile ? 100 : 320) * 1024 * 1024
    if (peak > budget) {
      if (info.format === 'mp3') console.warn('[Monja MP3] Full decode exceeds the memory budget', {
        estimatedBytes: Math.ceil(peak), budgetBytes: budget
      })
      throw new Error(info.splitUnavailable ? 'pcmLimitNoSplit' : 'pcmLimit')
    }
    show('decoding')
    const context = new Audio(1, 1, 24000)
    const bytes = await file.arrayBuffer()
    if (worker !== active) return
    const pcm = await context.decodeAudioData(bytes)
    if (worker !== active) return
    const planes = Array.from({ length: pcm.numberOfChannels }, (_, i) => Float32Array.from(pcm.getChannelData(i)))
    active.postMessage({ type: 'pcm', planes, rate: pcm.sampleRate, max: maximum(), bitrate: Number(bitrate.value) },
      planes.map(plane => plane.buffer))
  } catch (error) {
    if (worker !== active) return
    stop()
    let key = ['noAudio', 'pcmLimit', 'pcmLimitNoSplit'].includes(error.message) ? error.message : 'decodeError'
    if (error.name === 'NotSupportedError') key = 'noAudio'
    if (error instanceof RangeError || error.name === 'QuotaExceededError') key = 'memoryError'
    if (error.name === 'NotReadableError' || error.name === 'NotFoundError') key = 'readError'
    show(key, undefined, undefined, true)
  }
}

function baseName() {
  const value = file.name.replace(/\.[^.]*$/, '').replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_').replace(/^[. ]+|[. ]+$/g, '')
  return Array.from(value).slice(0, 100).join('') || 'audio'
}
function setOutput(result) {
  const split = mode.value === 'split'
  const prefix = baseName() + (split ? '' : '_' + bitrate.value + 'kbps')
  const suffix = split ? info.format : 'mp3'
  const makeName = i => prefix + (mode.value === 'compress' ? '' : '_' + String(i + 1).padStart(3, '0')) + '.' + suffix
  const items = result.map((part, i) => {
    const url = URL.createObjectURL(part.blob)
    urls.push(url)
    return { ...part, name: makeName(i), url }
  })
  output = { items, split, zipName: baseName() + '_split.zip', original: file.size,
    total: items.reduce((sum, part) => sum + part.blob.size, 0), elapsed: (performance.now() - startedAt) / 1000 }
  renderOutput()
}
function renderOutput() {
  el('results').hidden = !output
  el('zip-status').hidden = !zipState
  el('zip-status').textContent = zipState ? t(zipState) : ''
  el('zip').disabled = !!zipToken
  if (!output) return
  metrics('summary', [
    ['count', number(output.items.length)], ['sourceSize', size(output.original)], ['total', size(output.total)],
    ['saving', savings(output.original, output.total)], ['elapsed', time(output.elapsed)]
  ])
  el('result-note').textContent = output.split ? t('lossless') : ''
  el('result-note').hidden = !output.split
  el('outputs').replaceChildren(...output.items.map(part => {
    const row = node('li', '')
    const details = node('div', '')
    details.append(node('div', part.name, 'output-name'), node('div',
      time(part.start) + ' – ' + time(part.end) + ' · ' + t('duration') + ' ' + time(part.duration) + ' · ' + size(part.blob.size) +
      ' (' + number(part.blob.size) + ' B)', 'output-details'))
    const link = node('a', t('download'), 'download')
    link.href = part.url
    link.download = part.name
    link.setAttribute('aria-label', t('download') + ' ' + part.name)
    row.append(details, link)
    return row
  }))
}
function save(url, name) {
  const link = node('a', '')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
}
el('zip').addEventListener('click', async () => {
  if (!output || zipToken) return
  if (cachedZip) { save(cachedZip, output.zipName); return }
  if (output.total > (mobile ? 80 : 350) * 1024 * 1024 || output.items.length >= 65535) {
    zipState = 'zipLimit'
    renderOutput()
    return
  }
  const token = Symbol()
  const current = output
  zipToken = token
  zipState = 'zipWork'
  renderOutput()
  try {
    const chunks = []
    const zip = new Zip((error, bytes) => {
      if (error) throw error
      chunks.push(bytes)
    })
    for (const part of current.items) {
      const entry = new ZipPassThrough(part.name)
      zip.add(entry)
      for (let offset = 0; offset < part.blob.size; offset += 256 * 1024) {
        const end = Math.min(part.blob.size, offset + 256 * 1024)
        const bytes = new Uint8Array(await part.blob.slice(offset, end).arrayBuffer())
        if (zipToken !== token) { zip.terminate(); return }
        entry.push(bytes, end === part.blob.size)
      }
    }
    zip.end()
    cachedZip = URL.createObjectURL(new Blob(chunks, { type: 'application/zip' }))
    urls.push(cachedZip)
    save(cachedZip, current.zipName)
    zipState = undefined
  } catch {
    zipState = 'zipError'
  } finally {
    if (zipToken === token) {
      zipToken = undefined
      renderOutput()
    }
  }
})

locale()
if (location.origin === 'https://first-success.com' && /^\/portfolio\/audio-split-compress(?:\/|$)/.test(location.pathname)) {
  fetch('/api/counter.php?app=audio-split-compress', { method: 'POST', cache: 'no-store', credentials: 'same-origin' })
    .then(response => response.ok ? response.json() : null)
    .then(data => {
      if (data?.app !== 'audio-split-compress' || !Number.isSafeInteger(data.count) || data.count < 0) return
      el('count').textContent = data.count.toLocaleString('en-US')
      el('counter').hidden = false
    })
    .catch(() => {})
}