import encoderUrl from './generated/lamejs.js?url'
let Mp3Encoder
import { scanMp3, splitMp3 } from './mp3.js'
import { scanM4a, splitM4a } from './m4a.js'

let source, file
const send = (type, data = {}) => postMessage({ type, ...data })
const progress = (ratio, count) => send('progress', { ratio, count })
const outRate = 24000
const frameSamples = 576

function encoder(bitrate, max) {
  let lame, chunks, ticks = 0, consumed = 0, start = 0, cursor = 0
  const parts = []
  const buffer = new Int16Array(1152)
  const bytesPerFrame = 3 * bitrate
  const limit = max ? (Math.floor(max * outRate / frameSamples) - 4) * frameSamples : Infinity
  function output(bytes) {
    if (bytes.length) chunks.push(new Uint8Array(bytes))
  }
  function finishPart() {
    if (!lame) return
    if (cursor) output(lame.encodeBuffer(buffer.subarray(0, cursor)))
    output(lame.flush())
    const bytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
    const frames = bytes / bytesPerFrame
    if (!frames || !Number.isInteger(frames) || (max && (frames + 1) * frameSamples > max * outRate)) throw new Error('encodeError')

    // Write an Info frame with LAME gapless fields. Count even this frame against the time cap.
    const samples = consumed - start
    const delay = 576
    const padding = frames * frameSamples - samples - delay
    if (padding < 0 || padding > 4095) throw new Error('encodeError')
    const header = new Uint8Array(bytesPerFrame)
    header.set(chunks[0].subarray(0, 4))
    const view = new DataView(header.buffer)
    view.setUint32(13, 0x496e666f) // Info, after the MPEG-2 mono side information
    view.setUint32(17, 3)
    view.setUint32(21, frames)
    view.setUint32(25, bytes + header.length)
    header.set(Uint8Array.from('LAME3.98r', c => c.charCodeAt(0)), 29)
    header[50] = delay >> 4
    header[51] = ((delay & 15) << 4) | (padding >> 8)
    header[52] = padding & 255
    const blob = new Blob([header, ...chunks], { type: 'audio/mpeg' })
    parts.push({ blob, duration: samples / outRate, start: start / outRate, end: consumed / outRate })
    lame = undefined
    chunks = undefined
    cursor = 0
    progress(Math.min(1, consumed / outRate / source.duration), parts.length)
  }
  function write(value) {
    if (!lame) {
      start = consumed
      chunks = []
      lame = new Mp3Encoder(1, outRate, bitrate)
    }
    buffer[cursor++] = Math.round(Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767))
    consumed++
    if (cursor === buffer.length) {
      output(lame.encodeBuffer(buffer))
      cursor = 0
    }
    if (consumed - start === limit) finishPart()
  }

  // Integrate each input sample over the output clock. The accumulator spans every decoded block.
  let area = 0
  let rate
  return {
    add(planes, hz, from = 0, to = planes[0].length) {
      if (!rate) rate = hz
      if (rate !== hz || !planes.length) throw new Error('decodeError')
      for (let i = from; i < to; i++) {
        let sum = 0
        for (const plane of planes) sum += plane[i]
        const mono = sum / planes.length
        let remaining = outRate
        while (ticks + remaining >= rate) {
          const step = rate - ticks
          area += mono * step
          write(area / rate)
          remaining -= step
          ticks = 0
          area = 0
        }
        ticks += remaining
        area += mono * remaining
      }
    },
    finish() {
      if (ticks) write(area / ticks)
      finishPart()
      if (!parts.length) throw new Error('decodeError')
      return parts
    }
  }
}

async function streamEncode(bitrate, max) {
  const aac = source.ext === 'm4a'
  const config = {
    codec: aac ? source.decoderCodec : 'mp3',
    sampleRate: source.rate,
    numberOfChannels: source.channels
  }
  const fail = (reason, details = {}) => {
    if (!aac) send('mp3DecodeDiagnostic', { diagnostic: {
      reason, secureContext: globalThis.isSecureContext, worker: true,
      audioDecoder: typeof globalThis.AudioDecoder, config, ...details
    } })
    return undefined
  }
  if (!globalThis.AudioDecoder) return fail('AudioDecoder is unavailable in this worker')
  if (!aac && source.mixedChannels) return fail('The MP3 changes channel layout')
  if (!aac && source.frames[0].back) return fail('The first audio frame depends on missing reservoir bytes', {
    reservoirBytes: source.frames[0].back
  })
  if (aac && !source.config?.length) return
  if (aac) config.description = source.config
  try {
    if (!(await AudioDecoder.isConfigSupported(config)).supported) return fail('isConfigSupported returned false')
  } catch (error) {
    return fail('isConfigSupported threw an exception', { exception: error.message })
  }

  const enc = encoder(bitrate, max)
  const units = aac ? source.samples : source.frames
  const scale = aac ? source.scale : source.rate
  let bytes = new Uint8Array()
  let base = 0
  let position = 0
  let failure
  let stage = 'create decoder'
  let submitted = 0
  let flushTimer
  let decoder
  const inFlight = () => !aac && submitted * source.count - position >= 64 * source.count
  const mp3Trim = source.trimStart || source.trimEnd ? Math.min(source.trimStart + source.trimEnd, source.trimStart + 529) : 0
  try {
    decoder = new AudioDecoder({
      error: error => { failure = error },
      output(audio) {
        try {
          const first = aac ? Math.round(source.playStart * audio.sampleRate / scale) : mp3Trim
          const last = aac ? Math.round(source.playEnd * audio.sampleRate / scale) : mp3Trim + Math.round(source.duration * source.rate)
          const from = Math.max(0, first - position)
          const to = Math.min(audio.numberOfFrames, last - position)
          if (to > from) {
            const planes = []
            for (let i = 0; i < audio.numberOfChannels; i++) {
              const plane = new Float32Array(to - from)
              audio.copyTo(plane, { planeIndex: i, format: 'f32-planar', frameOffset: from, frameCount: plane.length })
              planes.push(plane)
            }
            enc.add(planes, audio.sampleRate)
          }
          position += audio.numberOfFrames
        } catch (error) {
          failure = error
        } finally {
          audio.close()
        }
      }
    })
    stage = 'configure decoder'
    decoder.configure(config)
    stage = 'read and decode frame'
    for (let i = 0; i < units.length; i++) {
      const unit = units[i]
      if (unit.offset < base || unit.offset + unit.size > base + bytes.length) {
        base = unit.offset
        bytes = new Uint8Array(await file.slice(base, base + Math.max(unit.size, 1024 * 1024)).arrayBuffer())
      }
      const time = aac ? unit.dts : i * source.count
      const timestamp = Math.round(time * 1000000 / scale)
      const chunk = {
        type: 'key',
        timestamp,
        data: bytes.subarray(unit.offset - base, unit.offset - base + unit.size)
      }
      if (!aac) chunk.duration = Math.round((time + source.count) * 1000000 / scale) - timestamp
      // MP3 frames stay on one decoder, in file order, so it retains the bit reservoir.
      decoder.decode(new EncodedAudioChunk(chunk))
      submitted++
      if (decoder.decodeQueueSize >= 32 || inFlight()) {
        const deadline = performance.now() + 5000
        while ((decoder.decodeQueueSize >= 16 || inFlight()) && !failure && decoder.state === 'configured') {
          if (performance.now() > deadline) throw new Error('Decoder queue or PCM output stalled')
          await new Promise(resolve => setTimeout(resolve, 4))
        }
      }
      if (failure || decoder.state !== 'configured') throw new Error('decodeError')
      if (i % 256 === 0) send('progress', { ratio: i / units.length })
    }
    stage = 'flush decoder'
    const flushed = decoder.flush()
    if (aac) await flushed
    else await Promise.race([flushed, new Promise((_, reject) => {
      flushTimer = setTimeout(() => reject(new Error('Decoder flush timed out')), 10000)
    })])
    const expected = aac ? Math.round(source.playEnd * source.rate / scale) : units.length * source.count
    if (failure) throw failure
    if (position < expected || (!aac && position !== expected)) {
      throw new Error('Decoded sample count differs from the frame index: ' + position + ' vs ' + expected)
    }
    stage = 'finish MP3 encoding'
    return enc.finish()
  } catch (error) {
    const exception = failure || error
    return fail(stage, { exception: { name: exception.name, message: exception.message },
      submittedFrames: submitted, decodedSamples: position, queueSize: decoder?.decodeQueueSize })
  } finally {
    clearTimeout(flushTimer)
    if (decoder && decoder.state !== 'closed') decoder.close()
  }
}

async function encodeWithMpg123(bitrate, max) {
  let decoder
  let offset, inputBytes
  let decodedSamples = 0
  try {
    const { MPEGDecoder } = await import('mpg123-decoder')
    const instance = new MPEGDecoder({ enableGapless: true })
    await instance.ready
    decoder = instance
    const enc = encoder(bitrate, max)
    const end = source.end ?? file.size
    const chunkSize = 64 * 1024
    for (offset = source.audioStart ?? 0; offset < end; offset += chunkSize) {
      const bytes = new Uint8Array(await file.slice(offset, Math.min(end, offset + chunkSize)).arrayBuffer())
      // decode drains the available output on each feed. Keep one decoder and
      // include the original Info/Xing header so mpg123 can apply gapless trim.
      inputBytes = bytes.length
      const decoded = decoder.decode(bytes)
      if (decoded.errors.length) {
        const error = new Error(decoded.errors[0].message)
        error.decoderErrors = decoded.errors
        error.samplesInFailedChunk = decoded.samplesDecoded
        throw error
      }
      if (decoded.samplesDecoded) enc.add(decoded.channelData, decoded.sampleRate)
      decodedSamples += decoded.samplesDecoded
      if (offset % (chunkSize * 16) === 0) progress(offset / end)
    }
    if (source.frames && decodedSamples !== Math.round(source.duration * source.rate)) {
      throw new Error('mpg123 sample count differs from verified frame index: ' + decodedSamples)
    }
    return enc.finish()
  } catch (error) {
    send('mp3DecodeDiagnostic', { diagnostic: { reason: 'mpg123 decoding failed', exception: error.message,
      offset, inputBytes, decodedSamples, samplesInFailedChunk: error.samplesInFailedChunk, decoderErrors: error.decoderErrors } })
    throw new Error('decodeError')
  } finally {
    decoder?.free()
  }
}

onmessage = async ({ data: { type, input, mode, max, bitrate, planes, rate, nativeInfo } }) => {
  try {
    if (type === 'inspect' || (type === 'run' && !source)) {
      file = input
      if (file.size > 1024 * 1024 * 1024) throw new Error('inputLimit')
      const ext = file.name.split('.').pop().toLowerCase()
      if (!['mp3', 'm4a'].includes(ext)) throw new Error('unsupported')
      if (ext === 'mp3') {
        try {
          source = nativeInfo ? { ext: 'mp3', ...nativeInfo } : await scanMp3(file, progress)
          if (source.excludedTrailerBytes) console.info('[Monja MP3] Excluded trailing bytes', {
            bytes: source.excludedTrailerBytes, audioStart: source.audioStart, audioEnd: source.end,
            validFrames: source.frames.length, duration: source.duration
          })
        } catch (error) {
          if (error.mp3Diagnostic) send('mp3Diagnostic', { diagnostic: error.mp3Diagnostic })
          if (!['mp3Structure', 'mp3Damaged', 'mp3FrameLimit'].includes(error.message)) throw error
          const { sampleRateHz: rate, channels } = error.mp3Diagnostic ?? {}
          send('mp3Native', { failure: error.message, rate, channels })
          return
        }
      } else {
        source = await scanM4a(file)
      }
      const { duration, ext: format, codec, channels, rate } = source
      if (!nativeInfo) send('info', { info: { duration, format, codec, channels, rate, splitUnavailable: source.interiorTags || source.opaqueTrailer } })
    }
    if ((type === 'run' && mode !== 'split') || type === 'pcm') {
      try {
        Mp3Encoder ??= (await import(/* @vite-ignore */ encoderUrl)).Mp3Encoder
      } catch {
        throw new Error('encodeError')
      }
    }
    if (type === 'run') {
      if (mode === 'split') {
        if (source.nativeOnly) throw new Error('unsafeMp3')
        const result = source.ext === 'mp3' ? splitMp3(file, source, max) : splitM4a(file, source, max, progress)
        send('result', { result })
      } else {
        let result = source.nativeOnly ? undefined : await streamEncode(bitrate, max)
        if (!result && source.ext === 'mp3') result = await encodeWithMpg123(bitrate, max)
        if (result) send('result', { result })
        else send('fallback')
      }
    }
    if (type === 'pcm') {
      const enc = encoder(bitrate, max)
      for (let i = 0; i < planes[0].length; i += 24000) {
        enc.add(planes, rate, i, Math.min(i + 24000, planes[0].length))
        if (i % 240000 === 0) progress(i / planes[0].length)
      }
      send('result', { result: enc.finish() })
    }
  } catch (error) {
    const keys = ['invalid', 'unsupported', 'unsafeM4a', 'unsafeMp3', 'inputLimit', 'encodeError', 'decodeError',
      'mp3Structure', 'mp3Damaged', 'mp3FrameLimit']
    let key = keys.includes(error.message) ? error.message : 'processingError'
    if (error instanceof RangeError || error.name === 'QuotaExceededError') key = 'memoryError'
    if (error.name === 'NotReadableError' || error.name === 'NotFoundError') key = 'readError'
    send('error', { key })
  }
}