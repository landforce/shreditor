// Speech cuts: where every cut in speech lands in the actual sound, measured
// on the ORIGINAL file. Transcript word times (whisper) drift 100-300 ms, so
// a cut set from them alone clips words, starts mid-syllable or keeps dead
// air and breaths. `shred check` scores each speech edge (Speech cuts);
// `shred waveform` draws them so the agent can look before it publishes.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Envelope resolution: one RMS level per 10 ms. */
const STEP = 0.01
const RATE = 8000
const SAMPLES = RATE * STEP
/** Sound this close past an out-point (or before an in-point) is cut off. */
const CLIP_WINDOW = 0.03
/** Quiet kept at a speech edge longer than this is dead air or a breath. */
export const MAX_EDGE_QUIET = 0.3
/** Dead air this long at a cut is a broken cut, not a loose one. */
const DEAD_AIR = 1.0
/** A quiet stretch must last this long to be a place to cut. */
const QUIET_RUN = 0.04
/** How far to look for a better cut point. */
const SEARCH = 0.6
/** Room left around speech when suggesting a cut. */
const PAD_AFTER = 0.06
const PAD_BEFORE = 0.04

function ffmpeg(args, encoding = 'buffer') {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-v', 'error', ...args], {
    encoding,
    maxBuffer: 512 * 1024 * 1024,
  })
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${String(r.stderr).trim().split('\n').pop()}`)
  return r.stdout
}

/** RMS level (dBFS) of every 10 ms of the file's audio, mono. */
export function decodeEnvelope(file) {
  const raw = ffmpeg(['-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'])
  const samples = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 4))
  const env = new Float32Array(Math.floor(samples.length / SAMPLES))
  for (let i = 0; i < env.length; i++) {
    let sum = 0
    for (let j = i * SAMPLES; j < (i + 1) * SAMPLES; j++) sum += samples[j] * samples[j]
    env[i] = sum > 0 ? 10 * Math.log10(sum / SAMPLES) : -120
  }
  return env
}

/**
 * The level above which the envelope counts as sound: 15 dB over the noise
 * floor (the 10th percentile), kept between -55 and -30 dBFS.
 */
export function soundThreshold(env) {
  if (!env.length) return -40
  const sorted = Float32Array.from(env).sort()
  const floor = sorted[Math.floor(sorted.length * 0.1)]
  return Math.min(-30, Math.max(-55, floor + 15))
}

const idx = (t) => Math.floor(t / STEP + 1e-6)
const loud = (env, thr, i) => i >= 0 && i < env.length && env[i] > thr
const anyLoud = (env, thr, from, to) => {
  for (let i = idx(from); i < idx(to); i++) if (loud(env, thr, i)) return true
  return false
}

/** Quiet time running back from t (dir -1) or forward (dir 1), up to `limit` seconds. */
function quietRun(env, thr, t, dir, limit = 2) {
  let n = 0
  const max = Math.round(limit / STEP)
  for (let i = dir < 0 ? idx(t) - 1 : idx(t); n < max && i >= 0 && i < env.length; i += dir) {
    if (env[i] > thr) break
    n++
  }
  return n * STEP
}

/** The first quiet run of QUIET_RUN seconds after t (dir 1) or before it (dir -1): its near edge. */
function nextQuiet(env, thr, t, dir) {
  const need = Math.round(QUIET_RUN / STEP)
  let run = 0
  for (let k = 0; k < Math.round(SEARCH / STEP); k++) {
    const i = dir > 0 ? idx(t) + k : idx(t) - 1 - k
    if (i < 0 || i >= env.length) return null
    run = env[i] > thr ? 0 : run + 1
    if (run === need) return dir > 0 ? (i - need + 1) * STEP : (i + need) * STEP
  }
  return null
}

/** Between-word dips: in running speech there is often no quiet, only a dip. */
const DIP_SEARCH = 0.15
const DIP_DEPTH = 8
const DIP_SLACK = 3

/** The quietest 10 ms within ±DIP_SEARCH of t, and how far it sits under the loudest. */
function dipNear(env, t) {
  let min = Infinity
  let max = -Infinity
  let at = t
  for (let i = idx(t - DIP_SEARCH); i <= idx(t + DIP_SEARCH); i++) {
    if (i < 0 || i >= env.length) continue
    if (env[i] < min) {
      min = env[i]
      at = (i + 0.5) * STEP
    }
    max = Math.max(max, env[i])
  }
  return { at, min, depth: max - min }
}

/** The edge's own level: the loudest 10 ms within 10 ms of it. */
function levelAt(env, t) {
  let max = -Infinity
  for (let i = idx(t) - 1; i <= idx(t); i++)
    if (i >= 0 && i < env.length) max = Math.max(max, env[i])
  return max
}

/**
 * Running speech with no quiet near the edge: fine when the cut sits in the
 * dip between two words (within DIP_SLACK dB of it), else fail and point at
 * the dip. No dip at all means the cut is inside a word.
 */
function dipVerdict(env, t, problem) {
  const dip = dipNear(env, t)
  if (dip.depth < DIP_DEPTH) return { status: 'fail', problem, suggest: null }
  if (levelAt(env, t) - dip.min <= DIP_SLACK) return { status: 'pass', note: 'between words' }
  return { status: 'fail', problem, suggest: dip.at }
}

/**
 * One speech edge judged against the sound: `fail` when the cut lands in
 * sound (a word cut off, or started mid-syllable), `warn` when it keeps more
 * than MAX_EDGE_QUIET of quiet (dead air or a breath), else `pass`. `suggest`
 * is the source second to move the edge to, when there is a better one.
 */
function judgeRaw(env, thr, kind, t, span) {
  if (kind === 'out') {
    if (anyLoud(env, thr, t, t + CLIP_WINDOW)) {
      const quiet = nextQuiet(env, thr, t, 1)
      if (quiet !== null)
        return {
          status: 'fail',
          problem: 'cuts off sound',
          suggest: quiet + Math.min(PAD_AFTER, QUIET_RUN / 2),
        }
      return dipVerdict(env, t, 'cuts off sound')
    }
    const kept = quietRun(env, thr, t, -1, span)
    if (kept > MAX_EDGE_QUIET) return keptQuiet(kept, span, t - kept + PAD_AFTER)
    return { status: 'pass' }
  }
  if (anyLoud(env, thr, t - CLIP_WINDOW, t)) {
    const quiet = nextQuiet(env, thr, t, -1)
    if (quiet !== null)
      return {
        status: 'fail',
        problem: 'starts mid-sound',
        suggest: quiet - Math.min(PAD_BEFORE, QUIET_RUN / 2),
      }
    return dipVerdict(env, t, 'starts mid-sound')
  }
  const kept = quietRun(env, thr, t, 1, span)
  if (kept > MAX_EDGE_QUIET) return keptQuiet(kept, span, t + kept - PAD_BEFORE)
  return { status: 'pass' }
}

/**
 * Quiet kept at an edge: a whole clip of it is dead air to remove (no edge
 * fixes it), over DEAD_AIR fails, else it's loose (warn).
 */
function keptQuiet(kept, span, suggest) {
  if (kept >= span - STEP * 2)
    return {
      status: 'fail',
      problem: 'whole clip is quiet',
      quiet: kept,
      suggest: null,
      quietClip: true,
    }
  return { status: kept > DEAD_AIR ? 'fail' : 'warn', problem: 'keeps quiet', quiet: kept, suggest }
}

/** A cut this close to the better point is tight, not broken. */
const TIGHT = 0.05

/** judgeRaw, with a miss of TIGHT or less a warning ("tight") instead of a fail. */
export function judgeEdge(env, thr, kind, t, span = 2) {
  const verdict = judgeRaw(env, thr, kind, t, span)
  if (
    verdict.status === 'fail' &&
    verdict.suggest != null &&
    Math.abs(verdict.suggest - t) <= TIGHT
  )
    return { ...verdict, status: 'warn', problem: `${verdict.problem} (tight)` }
  return verdict
}

const SPEECH = new Set(['speaker', 'voiceover'])

/**
 * Audio items that carry speech, in play order: a speaker or voiceover by its
 * media category or its track's role, with transcript words. Ambient sound
 * (b-roll, music) is cut on the picture or the beat, not here.
 */
export function speechItems(project, transcriptWordsOf, mediaById = {}) {
  const tracks = new Map((project.timeline?.tracks ?? []).map((t) => [t.id, t]))
  const isSpeech = (item) => {
    const track = tracks.get(item.trackId)
    return (
      SPEECH.has(mediaById[item.mediaId]?.category) ||
      SPEECH.has(track?.formatRole) ||
      SPEECH.has(track?.role)
    )
  }
  return (project.timeline?.items ?? [])
    .filter(
      (item) =>
        item.type === 'audio' &&
        item.mediaId &&
        isSpeech(item) &&
        transcriptWordsOf(item.mediaId)?.length,
    )
    .sort((a, b) => a.from - b.from || String(a.trackId).localeCompare(String(b.trackId)))
}

/**
 * Every speech edge as review rows: two clips back to back on one track are
 * a join (the out-point of one, the in-point of the next); any other start
 * or end is a row of its own.
 */
export function speechRows(items) {
  const rows = []
  const joinedIn = new Set()
  for (const item of items) {
    const end = item.from + item.durationInFrames
    const next = items.find(
      (other) => other !== item && other.trackId === item.trackId && other.from === end,
    )
    if (!joinedIn.has(item.id)) rows.push({ frame: item.from, in: item })
    if (next) {
      rows.push({ frame: end, out: item, in: next })
      joinedIn.add(next.id)
    } else rows.push({ frame: end, out: item })
  }
  return rows.sort((a, b) => a.frame - b.frame)
}

const srcFpsOf = (item, mediaById, fps) => item.sourceFps || mediaById[item.mediaId]?.fps || fps

/** A clip's edge in source seconds: its in-point (sourceStart) or out-point (sourceEnd). */
function edgeSec(item, kind, mediaById, fps) {
  const srcFps = srcFpsOf(item, mediaById, fps)
  if (kind === 'in') return (item.sourceStart ?? 0) / srcFps
  const end = item.sourceEnd ?? (item.sourceStart ?? 0) + item.durationInFrames * (item.speed || 1)
  return end / srcFps
}

/** The words either side of a source second: the last one ending by it, the first one after. */
function wordsAround(words, t) {
  let before = null
  let after = null
  for (const w of words ?? []) {
    if (w.end <= t + 0.05) before = w
    else if (!after && w.start >= t - 0.05) after = w
  }
  return { before: before?.text?.trim() ?? null, after: after?.text?.trim() ?? null }
}

/**
 * Speech cuts for `shred check` and `shred waveform`: every row with each of
 * its edges judged. `mediaFile(id)` is the original file, `wordsOf(id)` its
 * transcript words (source seconds). Envelopes are decoded once per media.
 */
export function analyzeSpeechCuts(project, { mediaById, mediaFile, wordsOf, fps }) {
  const items = speechItems(project, wordsOf, mediaById)
  if (!items.length) return null
  const cache = new Map()
  const audio = (mediaId) => {
    if (!cache.has(mediaId)) {
      const file = mediaFile(mediaId)
      let env = null
      try {
        env = file ? decodeEnvelope(file) : null
      } catch {
        env = null
      }
      cache.set(mediaId, env && { file, env, thr: soundThreshold(env) })
    }
    return cache.get(mediaId)
  }
  const edge = (item, kind) => {
    const t = edgeSec(item, kind, mediaById, fps)
    const srcFps = srcFpsOf(item, mediaById, fps)
    const a = audio(item.mediaId)
    const base = {
      kind,
      itemId: item.id,
      mediaId: item.mediaId,
      file: a?.file ?? null,
      sec: t,
      srcFps,
      words: wordsAround(wordsOf(item.mediaId), t),
    }
    if (!a) return { ...base, status: 'na' }
    // Quiet is measured only inside what the clip keeps.
    const span = Math.abs(
      edgeSec(item, 'out', mediaById, fps) - edgeSec(item, 'in', mediaById, fps),
    )
    const verdict = judgeEdge(a.env, a.thr, kind, t, span)
    const step = (srcFps * (item.speed || 1)) / fps
    const reach = reachable(a.env, t, verdict.suggest, srcFps, step)
    if (reach.stay && verdict.status === 'warn' && /tight/.test(verdict.problem))
      return { ...base, status: 'pass', note: 'within a frame of the best point', thr: a.thr }
    return { ...base, ...verdict, thr: a.thr, suggestFrame: reach.frame }
  }
  const rows = speechRows(items).map((row) => ({
    frame: row.frame,
    out: row.out ? edge(row.out, 'out') : null,
    in: row.in ? edge(row.in, 'in') : null,
  }))
  const edges = rows.flatMap((row) => [row.out, row.in].filter(Boolean))
  const count = (status) => edges.filter((e) => e.status === status).length
  return {
    rows,
    envelopes: cache,
    summary: { edges: edges.length, fail: count('fail'), warn: count('warn'), na: count('na') },
  }
}

/**
 * One `rippleEdge` op per flagged edge that has a better point: the clip's
 * edge goes to that source frame and everything after it moves with it (its
 * linked video too). A clip that is all quiet gets one `rippleDelete` instead. Ops name absolute source frames, so their order doesn't
 * matter. `callerId` says which cut and why.
 */
export function speechFixOps(result) {
  const ops = []
  const deleted = new Set()
  for (const [i, row] of result.rows.entries())
    for (const e of [row.out, row.in]) {
      if (e?.quietClip && !deleted.has(e.itemId)) {
        deleted.add(e.itemId)
        ops.push({ callerId: `cut${i + 1}-quiet-clip`, op: 'rippleDelete', id: e.itemId })
      }
      if (deleted.has(e?.itemId)) continue
      if (!e || (e.status !== 'fail' && e.status !== 'warn') || e.suggestFrame == null) continue
      if (e.suggestFrame === Math.round(e.sec * e.srcFps)) continue
      ops.push({
        callerId: `cut${i + 1}-${e.kind}-${e.status}`,
        op: 'rippleEdge',
        id: e.itemId,
        edge: e.kind === 'in' ? 'start' : 'end',
        sourceFrame: e.suggestFrame,
      })
    }
  return ops
}

/**
 * The suggested point as a source frame the edge can actually reach: a clip
 * moves in whole timeline frames, `step` source frames each. Of the two
 * reachable frames around the suggestion, the quieter. `stay` when that is
 * where the edge already is.
 */
function reachable(env, t, suggest, srcFps, step) {
  if (suggest == null) return { frame: null, stay: false }
  const now = t * srcFps
  const k = (suggest * srcFps - now) / step
  const level = (frame) => env[idx(frame / srcFps)] ?? -120
  const [a, b] = [Math.floor(k), Math.ceil(k)].map((n) => Math.max(0, Math.round(now + n * step)))
  const frame = level(a) <= level(b) ? a : b
  return { frame, stay: frame === Math.round(now) }
}

const clock = (frames, fps) => {
  const s = frames / fps
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`
}

function describeEdge(e) {
  const field = e.kind === 'in' ? 'sourceStart' : 'sourceEnd'
  const now = Math.round(e.sec * e.srcFps)
  const words =
    e.kind === 'out'
      ? `after "${e.words.before ?? '…'}"${e.words.after ? ` (next: "${e.words.after}")` : ''}`
      : `before "${e.words.after ?? '…'}"${e.words.before ? ` (prev: "${e.words.before}")` : ''}`
  const move =
    e.suggestFrame == null
      ? ''
      : `; move ${field} ${now} → ${e.suggestFrame} (${e.suggestFrame - now >= 0 ? '+' : ''}${e.suggestFrame - now} f, ${Math.round((e.suggestFrame / e.srcFps - e.sec) * 1000)} ms)`
  if (e.status === 'na') return `${e.kind} ${e.itemId}: couldn't read the audio`
  if (e.status === 'pass') return null
  if (e.quietClip)
    return `${e.kind} ${e.itemId}: the whole clip is quiet (dead air, no speech): remove it with rippleDelete`
  if (e.problem === 'keeps quiet')
    return `${e.kind} ${e.itemId} ${words}: keeps ${Math.round(e.quiet * 1000)} ms of quiet (dead air or a breath)${move}`
  if (e.suggestFrame == null)
    return `${e.kind} ${e.itemId} ${words}: ${e.problem}, no quiet or gap between words near it (the cut is inside a word: cut elsewhere)`
  return `${e.kind} ${e.itemId} ${words}: ${e.problem}${move}`
}

/** The Speech cuts section of `shred check` (and `shred waveform`'s legend). */
export function printSpeechCuts(say, result, fps, { numbered = false } = {}) {
  if (!result) return
  const { summary } = result
  const tag =
    summary.fail > 0 ? 'FAIL' : summary.warn > 0 ? 'WARN' : summary.na > 0 ? 'n/a ' : 'pass'
  say(
    `\nSpeech cuts  ${tag}  ${summary.edges} edges: ${summary.fail} in sound, ${summary.warn} tight or keeping quiet${summary.na ? `, ${summary.na} unreadable` : ''} (measured on the audio, not the transcript)`,
  )
  for (const [i, row] of result.rows.entries()) {
    const lines = [row.out, row.in].map((e) => e && describeEdge(e)).filter(Boolean)
    if (!numbered && !lines.length) continue
    const what = row.out && row.in ? 'join' : row.in ? 'start' : 'end'
    const label = numbered ? `${String(i + 1).padStart(3)}. ` : '  '
    say(
      `${label}${clock(row.frame, fps)}  frame ${row.frame}  ${what}${lines.length ? '' : '  ok'}`,
    )
    for (const line of lines) say(`        ${line}`)
  }
  if (summary.fail || summary.warn)
    say(
      '  Fix each with one rippleEdge op ({ op: "rippleEdge", id, edge: "start"|"end", sourceFrame }): the edge moves and everything after it follows (shred waveform --fix writes them all). A FAIL is a word cut off or started mid-sound: never publish one.',
    )
}

// ---- the picture ----------------------------------------------------------

const HALF_W = 600
const ROW_H = 120
const BEFORE = 1.0
const AFTER = 0.4
const ROWS_PER_SHEET = 16

const box = (x, y, w, h, color) =>
  `drawbox=x=${Math.round(x)}:y=${y}:w=${Math.max(1, Math.round(w))}:h=${h}:color=${color}:t=fill`

/**
 * One half of a row: the audio around an edge, kept side bright, trimmed side
 * dimmed, the cut in red, a suggested cut in green, transcript word starts as
 * yellow ticks on top and word ends as cyan ticks below.
 */
function halfChain(input, e, words, label) {
  const span = BEFORE + AFTER
  const start = e.kind === 'out' ? e.sec - BEFORE : e.sec - AFTER
  const x = (sec) => ((sec - start) / span) * HALF_W
  const filters = []
  const cutX = x(e.sec)
  filters.push(
    e.kind === 'out'
      ? box(cutX, 0, HALF_W - cutX, ROW_H, 'black@0.62')
      : box(0, 0, cutX, ROW_H, 'black@0.62'),
  )
  for (const w of words) {
    if (w.start >= start && w.start <= start + span)
      filters.push(box(x(w.start), 0, 1, 14, 'yellow'))
    if (w.end >= start && w.end <= start + span)
      filters.push(box(x(w.end), ROW_H - 14, 1, 14, 'cyan'))
  }
  if (e.suggestFrame != null) filters.push(box(x(e.suggestFrame / e.srcFps), 0, 2, ROW_H, 'lime'))
  filters.push(
    box(
      cutX - 1,
      0,
      3,
      ROW_H,
      e.status === 'fail' ? 'red' : e.status === 'warn' ? 'orange' : 'white',
    ),
  )
  const pad = Math.max(0, -start)
  return {
    args: ['-ss', String(Math.max(0, start)), '-t', String(span - pad), '-i', e.file],
    chain:
      `color=c=0x16161a:s=${HALF_W}x${ROW_H}:d=1[bg${label}];` +
      `[${input}:a]aformat=channel_layouts=mono,adelay=${Math.round(pad * 1000)}:all=1,` +
      `apad=pad_dur=${span},atrim=0:${span},showwavespic=s=${HALF_W}x${ROW_H}:colors=0x6cb6ff:scale=sqrt[w${label}];` +
      `[bg${label}][w${label}]overlay=format=auto,${filters.join(',')}[h${label}]`,
  }
}

function renderRow(row, wordsOf, out) {
  const inputs = []
  let count = 0
  const chains = []
  const halves = []
  for (const [k, e] of [
    ['a', row.out],
    ['b', row.in],
  ]) {
    if (e?.file) {
      const half = halfChain(count++, e, wordsOf(e.mediaId) ?? [], k)
      inputs.push(...half.args)
      chains.push(half.chain)
      halves.push(`[h${k}]`)
    } else {
      chains.push(`color=c=0x0c0c0e:s=${HALF_W}x${ROW_H}:d=1[h${k}]`)
      halves.push(`[h${k}]`)
    }
  }
  chains.push(`color=c=0xdddddd:s=4x${ROW_H}:d=1[sep]`)
  chains.push(`${halves[0]}[sep]${halves[1]}hstack=inputs=3,pad=iw:ih+6:0:0:color=0x000000[row]`)
  const args = [
    ...inputs,
    '-filter_complex',
    chains.join(';'),
    '-map',
    '[row]',
    '-frames:v',
    '1',
    '-y',
    out,
  ]
  ffmpeg(args)
}

/**
 * The waveform sheet(s): one row per speech join or edge, top to bottom in
 * play order, up to ROWS_PER_SHEET per image. Left: the outgoing clip up to
 * its out-point; right: the incoming clip from its in-point. Returns the files.
 */
export function renderSpeechSheets(result, wordsOf, outPath) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shred-waveform-'))
  const rowFiles = result.rows.map((row, i) => {
    const file = path.join(dir, `r${String(i).padStart(4, '0')}.png`)
    renderRow(row, wordsOf, file)
    return file
  })
  const base = path.resolve(outPath ?? path.join(dir, 'waveform.png'))
  const sheets = []
  for (let s = 0; s * ROWS_PER_SHEET < rowFiles.length; s++) {
    const files = rowFiles.slice(s * ROWS_PER_SHEET, (s + 1) * ROWS_PER_SHEET)
    const out = s === 0 ? base : base.replace(/(\.\w+)?$/, `-${s + 1}$1`)
    ffmpeg([
      ...files.flatMap((f) => ['-i', f]),
      '-filter_complex',
      files.length > 1 ? `vstack=inputs=${files.length}` : 'null',
      '-frames:v',
      '1',
      '-y',
      out,
    ])
    sheets.push({
      file: out,
      first: s * ROWS_PER_SHEET + 1,
      last: s * ROWS_PER_SHEET + files.length,
    })
  }
  return sheets
}
