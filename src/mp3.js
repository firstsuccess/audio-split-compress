const rates = [44100, 48000, 32000]
const high = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const low = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]

const layer1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448]
const layer2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384]
const lowLayer1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256]

function possibleCompleteMpegAudioFrame(bytes, offset, remaining) {
  // An 11-bit sync alone is common in binary metadata. Check the remaining
  // framing bits where present, including incomplete or free-format headers.
  if (bytes[offset] !== 255) return false
  const flags = bytes[offset + 1]
  if (flags === undefined) return remaining >= 4
  if ((flags & 0xe0) !== 0xe0 || ((flags >> 3) & 3) === 1 || (flags & 6) === 0) return false
  const indices = bytes[offset + 2]
  if (indices === undefined) return remaining >= 4
  const version = (flags >> 3) & 3
  const layer = 4 - ((flags >> 1) & 3)
  const rate = rates[(indices >> 2) & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4)
  const index = indices >> 4
  if (!rate || index === 15) return false
  if (remaining < 4) return false
  if (index === 0) return true // A free-format header does not declare its frame length.
  const table = version === 3 ? (layer === 1 ? layer1 : layer === 2 ? layer2 : high)
    : (layer === 1 ? lowLayer1 : low)
  const padding = (indices >> 1) & 1
  const bitrate = table[index] * 1000
  const length = layer === 1 ? (Math.floor(12 * bitrate / rate) + padding) * 4
    : Math.floor((layer === 3 && version !== 3 ? 72 : 144) * bitrate / rate) + padding
  return length <= remaining
}

function frame(bytes) {
  const [a, b, c, d] = bytes
  const version = (b >> 3) & 3
  if (a !== 255 || (b & 0xe0) !== 0xe0 || version === 1 || (b & 6) !== 2 || (d & 3) === 2) return
  const rate = rates[(c >> 2) & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4)
  const bitrate = (version === 3 ? high : low)[c >> 4]
  if (!rate || !bitrate) return
  const count = version === 3 ? 1152 : 576
  const channels = (d >> 6) === 3 ? 1 : 2
  const side = 4 + ((b & 1) ? 0 : 2)
  const data = side + (version === 3 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17))
  const size = Math.floor(count * 125 * bitrate / rate) + ((c >> 1) & 1)
  if (size <= data || bytes.length < data) return
  const back = version === 3 ? bytes[side] * 2 + (bytes[side + 1] >> 7) : bytes[side]

  // A granule with no spectral coefficients cannot carry signal into the filterbank.
  let bit = side * 8 + (version === 3 ? 9 + (channels === 1 ? 5 : 3) + channels * 4 : 8 + channels)
  let silent = true
  for (let i = 0; i < channels * (version === 3 ? 2 : 1); i++) {
    for (let n = 0; n < 21; n++) {
      const pos = bit + n
      if (bytes[pos >> 3] & (128 >> (pos & 7))) silent = false
    }
    bit += version === 3 ? 59 : 63
  }
  return { rate, bitrate, count, channels, size, data, back, silent, version }
}

const read = async (file, start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer())
const word = (bytes, start, length = 4) => String.fromCharCode(...bytes.subarray(start, start + length))

async function audioEnd(file, diagnostic) {
  let end = file.size
  while (end >= 32) {
    if (end >= 128 && word(await read(file, end - 128, end - 125), 0, 3) === 'TAG') {
      diagnostic.id3Present = true
      diagnostic.id3Bytes += 128
      end -= 128
      continue
    }
    const id3Footer = await read(file, end - 10, end)
    if (word(id3Footer, 0, 3) === '3DI' && id3Footer[3] === 4 && (id3Footer[5] & 16)) {
      diagnostic.id3Present = true
      diagnostic.offset = end - 10
      const size = id3Length(id3Footer)
      if (size > end) throw new Error('mp3Damaged')
      const header = await read(file, end - size, end - size + 10)
      if (word(header, 0, 3) !== 'ID3' || header.subarray(3).some((byte, i) => byte !== id3Footer[i + 3])) throw new Error('mp3Damaged')
      diagnostic.id3Bytes += size
      end -= size
      continue
    }
    const footer = await read(file, end - 32, end)
    if (word(footer, 0, 8) !== 'APETAGEX') break
    diagnostic.offset = end - 32
    const view = new DataView(footer.buffer)
    const version = view.getUint32(8, true)
    const size = view.getUint32(12, true)
    const header = Boolean(view.getUint32(20, true) & 0x80000000)
    // APEv2 stores the size including its footer and excluding its optional header.
    if (![1000, 2000].includes(version) || size < 32 || size + (header ? 32 : 0) > end) throw new Error('mp3Damaged')
    if (header && word(await read(file, end - size - 32, end - size - 24), 0, 8) !== 'APETAGEX') throw new Error('mp3Damaged')
    end -= size + (header ? 32 : 0)
  }
  return end
}

function id3Length(bytes) {
  if (bytes.length < 10) throw new Error('mp3Damaged')
  if (![2, 3, 4].includes(bytes[3]) || bytes.subarray(6, 10).some(x => x > 127)) throw new Error('mp3Structure')
  return 10 + bytes.subarray(6, 10).reduce((a, b) => a * 128 + b, 0) + (bytes[3] === 4 && (bytes[5] & 16) ? 10 : 0)
}

export async function scanMp3(file, progress) {
  const diagnostic = { fileBytes: file.size, id3Present: false, id3Bytes: 0, firstFrame: null,
    mpegVersion: null, layer: null, bitrateKbps: null, sampleRateHz: null, channels: null, validFrames: 0,
    offset: null, reason: 'Reading trailing tags (ID3 or APE)' }
  try {
    return await scan(file, progress, diagnostic)
  } catch (error) {
    error.mp3Diagnostic = { ...diagnostic, exception: { name: error.name, message: error.message, stack: error.stack } }
    throw error
  }
}

async function scan(file, progress, diagnostic) {
  let end = await audioEnd(file, diagnostic)
  diagnostic.offset = 0
  diagnostic.reason = 'Reading file signature and leading ID3 tags'
  let offset = 0
  let head = await read(file, 0, 16)
  if (['RIFF', 'fLaC', 'OggS'].includes(word(head, 0)) || word(head, 4) === 'ftyp') throw new Error('unsupported')
  while (word(head, 0, 3) === 'ID3') {
    diagnostic.id3Present = true
    diagnostic.offset = offset
    const size = id3Length(head)
    diagnostic.id3Bytes += size
    offset += size
    if (offset >= end) {
      diagnostic.reason = 'Leading ID3 tag reaches beyond the available audio'
      throw new Error('mp3Damaged')
    }
    head = await read(file, offset, offset + 10)
  }

  const frames = []
  let format, tagged = false, trimStart = 0, trimEnd = 0, mixedChannels = false
  let interiorTags = false
  let opaqueTrailer = false
  let excludedTrailerBytes = 0
  let unconfirmedFrame = null
  let block = new Uint8Array(), base = -1
  diagnostic.reason = 'No consecutive Layer III frame headers found in the sync search window'
  const searchEnd = Math.min(end, offset + 16 * 1024 * 1024)
  while (offset < end) {
    diagnostic.offset = offset
    // The read window overlaps by more than the largest Layer III frame and its next header.
    if (base === -1 || (base + block.length < end && offset + 3000 > base + block.length)) {
      diagnostic.reason = 'Reading a partial file window'
      base = offset
      block = await read(file, offset, Math.min(end, offset + 1024 * 1024))
      progress?.(offset / file.size)
    }
    const pos = offset - base
    const bytes = block.subarray(pos)
    const f = bytes[0] === 255 ? frame(bytes) : undefined
    if (!format) {
      const next = f && frame(bytes.subarray(f.size))
      const compatible = next && next.rate === f.rate && next.version === f.version
      if (!f || (!compatible && offset + f.size !== end)) {
        if (f && offset + f.size <= end && unconfirmedFrame === null) unconfirmedFrame = offset
        if (++offset >= searchEnd) {
          diagnostic.reason = 'No consecutive Layer III frame headers found in the sync search window'
          if (unconfirmedFrame !== null) diagnostic.unconfirmedFrame = unconfirmedFrame
          throw new Error('mp3Structure')
        }
        continue
      }
      format = f
      diagnostic.firstFrame = offset
      diagnostic.mpegVersion = ({ 0: '2.5', 2: '2', 3: '1' })[f.version]
      diagnostic.layer = 3
      diagnostic.bitrateKbps = f.bitrate
      diagnostic.sampleRateHz = f.rate
      diagnostic.channels = f.channels
      if (unconfirmedFrame !== null) {
        diagnostic.reason = 'An earlier plausible frame could not be verified'
        diagnostic.unconfirmedFrame = unconfirmedFrame
        diagnostic.offset = unconfirmedFrame
        throw new Error('mp3Structure')
      }
      const xing = f.data + 4 <= f.size ? word(bytes, f.data) : ''
      tagged = xing === 'Xing' || xing === 'Info' || (f.size >= 40 && word(bytes, 36) === 'VBRI')
      if ((xing === 'Xing' || xing === 'Info') && f.data + 8 <= f.size) {
        const flags = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(f.data + 4)
        const start = f.data + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0)
        if (start + 24 <= f.size && /^(LAME|Lavc|Lavf)/.test(word(bytes, start))) {
          trimStart = (bytes[start + 21] << 4) | (bytes[start + 22] >> 4)
          trimEnd = ((bytes[start + 22] & 15) << 8) | bytes[start + 23]
        }
      }
      if (tagged) {
        offset += f.size
        continue
      }
    }
    if (!f && word(bytes, 0, 3) === 'ID3') {
      // Some recorders concatenate MP3 segments with ID3 tags between complete frames.
      diagnostic.reason = 'Reading an ID3 tag between audio frames'
      diagnostic.id3Present = true
      const size = id3Length(bytes)
      if (offset + size > end) throw new Error('mp3Damaged')
      diagnostic.id3Bytes += size
      offset += size
      interiorTags = true
      continue
    }
    if (!f || offset + f.size > end) {
      diagnostic.reason = 'Invalid Layer III frame header or unrecognized trailing data'
      diagnostic.headerHex = Array.from(bytes.subarray(0, 4), value => value.toString(16).padStart(2, '0')).join(' ')
      // Inspect the entire suffix in bounded reads. Keep two bytes of overlap
      // to detect an MPEG header at the end of a read, or an incomplete one at EOF.
      if (frames.length < 2) throw new Error('mp3Structure')
      const window = 1024 * 1024
      for (let cursor = offset; cursor < end; cursor += window) {
        const tail = await read(file, cursor, Math.min(end, cursor + window + 2))
        const checked = tail.subarray(0, window)
        const sync = checked.findIndex((value, i) => value === 255 && possibleCompleteMpegAudioFrame(tail, i, end - cursor - i))
        if (sync !== -1) {
          diagnostic.offset = cursor + sync
          diagnostic.headerHex = Array.from(tail.subarray(sync, sync + 4), value => value.toString(16).padStart(2, '0')).join(' ')
          diagnostic.reason = 'Possible complete MPEG audio frame after a break in the frame sequence'
          throw new Error('mp3Structure')
        }
        opaqueTrailer ||= checked.some(value => value !== 0)
      }
      excludedTrailerBytes = end - offset
      end = offset
      break
    }
    if (f.rate !== format.rate || f.version !== format.version) {
      diagnostic.reason = 'MPEG version or sample rate changed between frames'
      diagnostic.sampleRateHz = null
      throw new Error('mp3Structure')
    }
    if (frames.length >= 3000000) {
      diagnostic.reason = 'Frame index capacity exceeded'
      throw new Error('mp3FrameLimit')
    }
    mixedChannels ||= f.channels !== format.channels
    if (mixedChannels) diagnostic.channels = null
    frames.push({ offset, size: f.size, data: f.data, back: f.back, silent: f.silent })
    diagnostic.validFrames = frames.length
    offset += f.size
  }
  if (!frames.length) {
    diagnostic.reason = 'No audio frames after excluding metadata'
    throw new Error('mp3Structure')
  }
  const total = frames.length * format.count
  if (trimStart + trimEnd >= total) trimStart = trimEnd = 0
  return { ...format, frames, audioStart: diagnostic.firstFrame, end, tagged, trimStart, trimEnd, mixedChannels, interiorTags, opaqueTrailer, excludedTrailerBytes,
    duration: (total - trimStart - trimEnd) / format.rate, ext: 'mp3', codec: 'MP3' }
}

export function splitMp3(file, src, max) {
  const { frames, end, count, rate, tagged } = src
  const seconds = count / rate
  if (src.mixedChannels || src.interiorTags || src.opaqueTrailer) throw new Error('unsafeMp3')
  if (frames.length * count <= max * rate && !tagged && !frames[0].back) {
    return [{ blob: file.slice(frames[0].offset, end, 'audio/mpeg'), start: 0, end: src.duration, duration: src.duration }]
  }
  if (src.duration <= max && tagged && frames.length * count <= max * rate) {
    return [{ blob: file, start: 0, end: src.duration, duration: src.duration }]
  }
  if (tagged || frames[0].back) throw new Error('unsafeMp3')

  // Require clean filterbank history on both sides and verify the full initial reservoir window.
  function safeBoundary(index) {
    if (!frames[index - 2]?.silent || !frames[index - 1]?.silent || !frames[index].silent || frames[index].back !== 0) return false
    let available = 0
    const required = src.version === 3 ? 511 : 255
    for (let j = index; j < frames.length && available < required; j++) {
      if (frames[j].back > available) return false
      available += frames[j].size - frames[j].data
    }
    return true
  }
  const limit = Math.floor(max * rate / count)
  const result = []
  for (let i = 0; i < frames.length;) {
    let j = Math.min(i + limit, frames.length)
    if (j < frames.length) {
      while (j > i && !safeBoundary(j)) j--
      if (j === i) throw new Error('unsafeMp3')
    }
    result.push({
      blob: file.slice(frames[i].offset, frames[j]?.offset ?? end, 'audio/mpeg'),
      start: i * seconds, end: j * seconds, duration: (j - i) * seconds
    })
    i = j
  }
  return result
}