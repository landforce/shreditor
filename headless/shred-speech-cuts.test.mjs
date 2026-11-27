import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  analyzeSpeechCuts,
  judgeEdge,
  renderSpeechSheets,
  soundThreshold,
  speechItems,
  speechRows,
} from '../skills/shreditor-edit/scripts/speech-cuts.mjs'

/** A 10 ms envelope from [startSec, endSec, dB] spans over a -70 dB floor. */
function envelope(seconds, spans) {
  const env = new Float32Array(Math.round(seconds / 0.01)).fill(-70)
  for (const [a, b, db] of spans)
    for (let i = Math.round(a / 0.01); i < Math.round(b / 0.01); i++) env[i] = db
  return env
}
const THR = -45

test('the threshold sits 15 dB over the noise floor, within -55..-30', () => {
  assert.equal(soundThreshold(envelope(4, [[1, 3, -20]])), -55)
  assert.equal(soundThreshold(envelope(4, [[0, 4, -50]])), -35)
  assert.equal(soundThreshold(envelope(4, [[0, 4, -20]])), -30)
})

test('an out-point inside a word fails and points past the word', () => {
  const env = envelope(3, [[0.5, 1.4, -20]])
  const v = judgeEdge(env, THR, 'out', 1.2)
  assert.equal(v.status, 'fail')
  assert.equal(v.problem, 'cuts off sound')
  assert.ok(v.suggest > 1.4 && v.suggest < 1.5, `suggest ${v.suggest}`)
})

test('an in-point inside a word fails and points before the word', () => {
  const env = envelope(3, [[1.0, 2.0, -20]])
  const v = judgeEdge(env, THR, 'in', 1.3)
  assert.equal(v.status, 'fail')
  assert.equal(v.problem, 'starts mid-sound')
  assert.ok(v.suggest < 1.0 && v.suggest > 0.9, `suggest ${v.suggest}`)
})

test('a cut just after the word passes; one that keeps dead air warns', () => {
  const env = envelope(3, [[0.5, 1.0, -20]])
  assert.equal(judgeEdge(env, THR, 'out', 1.05).status, 'pass')
  const v = judgeEdge(env, THR, 'out', 1.6)
  assert.equal(v.status, 'warn')
  assert.equal(v.problem, 'keeps quiet')
  assert.ok(Math.abs(v.quiet - 0.6) < 0.02)
  assert.ok(Math.abs(v.suggest - 1.06) < 0.02)
  assert.equal(judgeEdge(env, THR, 'in', 0.1).status, 'warn')
  assert.equal(judgeEdge(env, THR, 'in', 0.47).status, 'pass')
})

test('running speech: a cut in the dip between words passes, beside it fails', () => {
  // Two words with a 12 dB dip and no quiet between them.
  const env = envelope(3, [
    [0.5, 1.0, -20],
    [1.0, 1.03, -32],
    [1.03, 1.9, -20],
  ])
  assert.equal(judgeEdge(env, THR, 'out', 1.02).status, 'pass')
  const v = judgeEdge(env, THR, 'out', 0.9)
  assert.equal(v.status, 'fail')
  assert.ok(Math.abs(v.suggest - 1.005) < 0.02, `suggest ${v.suggest}`)
})

test('quiet is measured inside the clip: all quiet is dead air to delete, over 1 s fails', () => {
  const env = envelope(4, [[0.2, 0.5, -20]])
  // A clip of 1.0-1.5 s keeps only quiet.
  const whole = judgeEdge(env, THR, 'in', 1.0, 0.5)
  assert.equal(whole.status, 'fail')
  assert.equal(whole.quietClip, true)
  // 1.5 s of quiet after the word, inside a 2 s clip: dead air.
  assert.equal(judgeEdge(env, THR, 'out', 2.0, 1.9).status, 'fail')
  // 0.5 s: loose.
  assert.equal(judgeEdge(env, THR, 'out', 1.0, 1.0).status, 'warn')
})

test('a miss of 50 ms or less is tight (warn), not broken', () => {
  const env = envelope(3, [[0.5, 1.0, -20]])
  const v = judgeEdge(env, THR, 'out', 0.99)
  assert.equal(v.status, 'warn')
  assert.match(v.problem, /tight/)
})

test('only speaker and voiceover audio with words counts as speech', () => {
  const project = {
    timeline: {
      tracks: [
        { id: 'a1', role: 'speaker' },
        { id: 'a2', role: 'music' },
      ],
      items: [
        { id: 's', type: 'audio', mediaId: 'cam', trackId: 'a1', from: 0, durationInFrames: 30 },
        { id: 'm', type: 'audio', mediaId: 'song', trackId: 'a2', from: 0, durationInFrames: 30 },
        { id: 'b', type: 'audio', mediaId: 'broll', trackId: 'a3', from: 0, durationInFrames: 30 },
        { id: 'v', type: 'audio', mediaId: 'vo', trackId: 'a3', from: 30, durationInFrames: 30 },
      ],
    },
  }
  const words = () => [{ start: 0, end: 1, text: 'hi' }]
  const mediaById = { broll: { category: 'b-roll' }, vo: { category: 'voiceover' } }
  assert.deepEqual(
    speechItems(project, words, mediaById).map((i) => i.id),
    ['s', 'v'],
  )
})

test('clips back to back on a track are joins; other edges stand alone', () => {
  const items = [
    { id: 'a', trackId: 't', from: 0, durationInFrames: 30 },
    { id: 'b', trackId: 't', from: 30, durationInFrames: 30 },
    { id: 'c', trackId: 't', from: 90, durationInFrames: 30 },
  ]
  const rows = speechRows(items)
  assert.deepEqual(
    rows.map((r) => r.frame),
    [0, 30, 60, 90, 120],
  )
  assert.deepEqual(
    rows.map((r) => Object.keys(r).sort().join()),
    ['frame,in', 'frame,in,out', 'frame,out', 'frame,in', 'frame,out'],
  )
  assert.equal(rows[1].out.id, 'a')
  assert.equal(rows[1].in.id, 'b')
})

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0

test('on real audio: measures a cut, draws the sheet', { skip: !hasFfmpeg }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-cuts-'))
  try {
    // 0.5 s quiet, 1 s tone ("a word"), 1.5 s quiet.
    const file = path.join(dir, 'speech.wav')
    const r = spawnSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=f=220:d=1,adelay=500:all=1,apad=pad_dur=1.5',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-t',
      '3',
      file,
    ])
    assert.equal(r.status, 0, String(r.stderr))
    const words = [{ start: 0.5, end: 1.5, text: 'word' }]
    const project = {
      metadata: { fps: 30 },
      timeline: {
        tracks: [{ id: 't', role: 'speaker' }],
        items: [
          // Plays 0.0-1.2 s of the source: the word is cut off at 1.2 s.
          {
            id: 'x',
            type: 'audio',
            mediaId: 'm',
            trackId: 't',
            from: 0,
            durationInFrames: 36,
            sourceStart: 0,
            sourceEnd: 36,
            sourceFps: 30,
          },
        ],
      },
    }
    const result = analyzeSpeechCuts(project, {
      mediaById: {},
      mediaFile: () => file,
      wordsOf: () => words,
      fps: 30,
    })
    const [start, end] = result.rows
    assert.equal(start.in.status, 'warn', 'keeps the 0.5 s of quiet before the word')
    assert.equal(end.out.status, 'fail')
    assert.ok(Math.abs(end.out.suggestFrame - 46) <= 2, `suggestFrame ${end.out.suggestFrame}`)
    const sheets = renderSpeechSheets(result, () => words, path.join(dir, 'w.png'))
    assert.equal(sheets.length, 1)
    assert.ok(fs.statSync(sheets[0].file).size > 1000)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
