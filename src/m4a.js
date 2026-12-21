import { createFile, MP4BoxBuffer } from 'mp4box'

const text = value => Uint8Array.from(value, c => c.charCodeAt(0))
const n32 = (...values) => {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  values.forEach((value, i) => view.setUint32(i * 4, value))
  return bytes
}
const n16 = (...values) => {
  const bytes = new Uint8Array(values.length * 2)
  const view = new DataView(bytes.buffer)
  values.forEach((value, i) => view.setUint16(i * 2, value))
  return bytes
}
const zero = n => new Uint8Array(n)
function box(type, ...parts) {
  const bytes = new Uint8Array(8 + parts.reduce((sum, part) => sum + part.length, 0))
  bytes.set(n32(bytes.length), 0)
  bytes.set(text(type), 4)
  let offset = 8
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

function children(bytes, start, end) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const list = []
  while (start + 8 <= end) {
    const size = view.getUint32(start)
    if (size < 8 || size > end - start) throw new Error('invalid')
    list.push({ start, end: start + size, type: String.fromCharCode(...bytes.subarray(start + 4, start + 8)) })
    start += size
  }
  if (start !== end) throw new Error('invalid')
  return list
}

export async function scanM4a(file) {
  let movie, brands
  const media = []
  let boxCount = 0
  for (let p = 0; p < file.size;) {
    if (++boxCount > 10000) throw new Error('invalid')
    const header = new Uint8Array(await file.slice(p, p + 16).arrayBuffer())
    if (header.length < 8) throw new Error('invalid')
    const view = new DataView(header.buffer)
    const code = String.fromCharCode(...header.subarray(4, 8))
    let size = view.getUint32(0)
    const width = size === 1 ? 16 : 8
    if (width === 16 && header.length < 16) throw new Error('invalid')
    if (size === 1) size = Number(view.getBigUint64(8))
    if (size === 0) size = file.size - p
    if (size < width || size > file.size - p) throw new Error('invalid')
    if (code === 'ftyp') {
      if (brands || width !== 8 || size < 16 || size > 1024) throw new Error('invalid')
      brands = await file.slice(p, p + size).arrayBuffer()
    }
    if (code === 'moov') {
      if (movie || width !== 8 || size > 32 * 1024 * 1024) throw new Error('invalid')
      movie = new Uint8Array(await file.slice(p, p + size).arrayBuffer())
    }
    if (code === 'moof') throw new Error('unsupported')
    if (code === 'mdat') media.push([p + width, p + size])
    p += size
  }
  if (!movie || !brands || !media.length) throw new Error('invalid')
  let parent = { start: 0, end: movie.length }
  let table
  for (const type of ['trak', 'mdia', 'minf', 'stbl', 'stsd']) {
    const matches = children(movie, parent.start + 8, parent.end).filter(b => b.type === type)
    if (matches.length !== 1) throw new Error('unsupported')
    if (type === 'stsd') table = children(movie, parent.start + 8, parent.end)
    parent = matches[0]
  }
  const entries = children(movie, parent.start + 16, parent.end)
  if (entries.length !== 1 || entries[0].type !== 'mp4a') throw new Error('unsupported')
  const entry = entries[0]
  const entryView = new DataView(movie.buffer)
  if (entry.end - entry.start < 36 || entryView.getUint16(entry.start + 16) !== 0) throw new Error('unsupported')
  const codecBox = children(movie, entry.start + 36, entry.end).find(b => b.type === 'esds')
  if (!codecBox) throw new Error('unsupported')

  // Bound sample and table counts before handing untrusted metadata to MP4Box.js.
  const layout = { stsz: [16, 4], stts: [12, 8], stsc: [12, 12], stco: [12, 4],
    co64: [12, 8], ctts: [12, 8], stss: [12, 4] }
  const seen = new Set()
  for (const item of table) {
    if (item.type === 'stz2') throw new Error('unsupported')
    if (!Object.hasOwn(layout, item.type)) continue
    if (seen.has(item.type)) throw new Error('invalid')
    seen.add(item.type)
    const [offset, stride] = layout[item.type]
    const length = item.end - item.start
    if (length < offset + 4) throw new Error('invalid')
    const count = entryView.getUint32(item.start + offset)
    const fixed = item.type === 'stsz' && entryView.getUint32(item.start + 12)
    if (count > 2200000 || (!fixed && count > (length - offset - 4) / stride)) throw new Error('invalid')
  }
  if (!seen.has('stsz') || !seen.has('stts') || !seen.has('stsc') || seen.has('stco') === seen.has('co64')) throw new Error('invalid')

  const parsed = createFile()
  let info
  parsed.onReady = value => { info = value }
  parsed.onError = () => { throw new Error('invalid') }
  parsed.appendBuffer(MP4BoxBuffer.fromArrayBuffer(brands, 0))
  parsed.appendBuffer(MP4BoxBuffer.fromArrayBuffer(movie.buffer, brands.byteLength))
  if (info?.tracks.length !== 1 || info.audioTracks.length !== 1) throw new Error('unsupported')
  const track = info.audioTracks[0]
  if (track.codec !== 'mp4a.40.2') throw new Error('unsupported')
  const samples = parsed.getTrackSamplesInfo(track.id)
  if (!samples?.length || samples.length > 2200000 || !track.timescale) throw new Error('invalid')
  const config = samples[0].description.esds?.esd?.findDescriptor(4)?.findDescriptor(5)?.data
  let end = 0
  let lastOffset = 0
  let mediaIndex = 0
  for (const s of samples) {
    while (mediaIndex < media.length && s.offset >= media[mediaIndex][1]) mediaIndex++
    const range = media[mediaIndex]
    if (!range || s.offset < range[0] || s.offset < lastOffset || !Number.isSafeInteger(s.size) || s.size <= 0 ||
        s.offset + s.size > range[1] || s.dts !== end || s.cts !== s.dts || !s.is_sync ||
        !Number.isSafeInteger(s.duration) || s.duration <= 0 || s.description_index !== samples[0].description_index) throw new Error('invalid')
    end += s.duration
    lastOffset = s.offset + s.size
  }
  let playStart = 0
  let playEnd = end
  if (track.edits?.length) {
    const e = track.edits[0]
    if (track.edits.length !== 1 || e.media_time < 0 || e.media_rate_integer !== 1 || e.media_rate_fraction !== 0 ||
        !info.timescale || e.segment_duration <= 0) throw new Error('unsupported')
    playStart = e.media_time
    playEnd = Math.min(end, playStart + Math.round(e.segment_duration * track.timescale / info.timescale))
    if (playStart >= playEnd) throw new Error('invalid')
  }

  // Keep the sample entry fields and decoder setup, dropping optional metadata.
  const stsd = box('stsd', n32(0, 1), box('mp4a', movie.subarray(entry.start + 8, entry.start + 36), movie.subarray(codecBox.start, codecBox.end)))
  return { ext: 'm4a', codec: 'AAC-LC', decoderCodec: track.codec, config, samples, stsd,
    scale: track.timescale, rate: track.audio.sample_rate, channels: track.audio.channel_count,
    playStart, playEnd, duration: (playEnd - playStart) / track.timescale }
}

const matrix = n32(65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824)
const ftyp = box('ftyp', text('M4A '), n32(0), text('M4A isommp42'))
function buildM4a(file, src, first, last, playStart, playEnd) {
  const samples = src.samples
  const start = samples[first].dts
  const lastSample = samples[last - 1]
  const coded = lastSample.dts + lastSample.duration - start
  const visible = playEnd - playStart
  const sizes = new Uint8Array((last - first) * 4)
  const sizeView = new DataView(sizes.buffer)
  const chunks = []
  const timing = []
  let payload = 0
  let from = samples[first].offset
  let to = from
  for (let i = first; i < last; i++) {
    const { offset, size, duration } = samples[i]
    if (offset !== to) {
      chunks.push(file.slice(from, to))
      from = offset
    }
    to = offset + size
    sizeView.setUint32((i - first) * 4, size)
    payload += size
    if (timing.at(-1) === duration) timing[timing.length - 2]++
    else timing.push(1, duration)
  }
  chunks.push(file.slice(from, to))
  if (payload + 8 > 0xffffffff || coded > 0xffffffff || playStart - start > 0x7fffffff) throw new Error('unsafeM4a')
  const times = new Uint8Array(timing.length * 4)
  const timeView = new DataView(times.buffer)
  timing.forEach((entry, i) => timeView.setUint32(i * 4, entry))
  const stbl = box('stbl', src.stsd, box('stts', n32(0, timing.length / 2), times),
    box('stsc', n32(0, 1, 1, last - first, 1)), box('stsz', n32(0, 0, last - first), sizes),
    box('stco', n32(0, 1, ftyp.length + 8)))
  const minf = box('minf', box('smhd', zero(8)),
    box('dinf', box('dref', n32(0, 1), box('url ', n32(1)))), stbl)
  const mdia = box('mdia', box('mdhd', n32(0, 0, 0, src.scale, coded), n16(0x55c4, 0)),
    box('hdlr', n32(0, 0), text('soun'), zero(13)), minf)
  const trak = box('trak',
    box('tkhd', n32(7, 0, 0, 1, 0, visible), zero(12), n16(256, 0), matrix, zero(8)),
    box('edts', box('elst', n32(0, 1, visible, playStart - start, 65536))), mdia)
  const moov = box('moov', box('mvhd', n32(0, 0, 0, src.scale, visible, 65536), n16(256, 0),
    zero(8), matrix, zero(24), n32(2)), trak)
  return new Blob([ftyp, n32(payload + 8), text('mdat'), ...chunks, moov], { type: 'audio/mp4' })
}

export function splitM4a(file, src, max, progress) {
  const samples = src.samples
  const result = []
  const limit = max * src.scale
  let start = src.playStart
  let next = 0
  while (start < src.playEnd) {
    while (samples[next].dts + samples[next].duration <= start) next++
    // Preserve two AAC access units of decode history. The edit list excludes preroll from presentation.
    const first = Math.max(0, next - 2)
    const bound = samples[first].dts + limit
    let last = next
    let end = samples[last].dts
    while (last < samples.length && end < src.playEnd && samples[last].dts + samples[last].duration <= bound) {
      end = samples[last].dts + samples[last].duration
      last++
    }
    end = Math.min(src.playEnd, end)
    if (end <= start) throw new Error('unsafeM4a')
    result.push({ blob: buildM4a(file, src, first, last, start, end), start: (start - src.playStart) / src.scale,
      end: (end - src.playStart) / src.scale, duration: (end - start) / src.scale })
    progress?.(end / src.playEnd, result.length)
    start = end
  }
  return result
}