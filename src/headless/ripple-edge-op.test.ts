import { describe, expect, it } from 'vite-plus/test'
import type { Project, ProjectTimeline } from '@/types/project'
import type { TimelineItem } from '@/types/timeline'
import { editProject, type EditOp } from './edit'

const track = (id: string, order: number, kind: 'video' | 'audio' = 'video') => ({
  id,
  name: id,
  kind,
  height: 60,
  locked: false,
  syncLock: true,
  visible: true,
  muted: false,
  solo: false,
  order,
})

/**
 * A talking head at 30 fps from 60 fps source: two speech clips back to back
 * (video + linked audio each), captions over each, a title spanning the join,
 * and a marker on the second clip.
 *   A: timeline 0-60, source 0-120      B: timeline 60-120, source 300-420
 */
function project(): Project {
  const clip = (
    id: string,
    type: 'video' | 'audio',
    trackId: string,
    from: number,
    src: number,
    group: string,
  ) =>
    ({
      id,
      type,
      trackId,
      from,
      durationInFrames: 60,
      label: id,
      src: '',
      mediaId: 'cam',
      sourceStart: src,
      sourceEnd: src + 120,
      sourceDuration: 3600,
      sourceFps: 60,
      speed: 1,
      linkedGroupId: group,
      ...(type === 'video' ? { transform: {} } : { volume: 0 }),
    }) as unknown as TimelineItem
  const text = (id: string, trackId: string, from: number, durationInFrames: number) =>
    ({
      id,
      type: 'text',
      trackId,
      from,
      durationInFrames,
      label: id,
      text: id,
      color: '#fff',
      fontSize: 60,
    }) as unknown as TimelineItem
  return {
    id: 'p',
    name: 'ripple',
    description: '',
    createdAt: 0,
    updatedAt: 0,
    duration: 120,
    schemaVersion: 14,
    metadata: { width: 1080, height: 1920, fps: 30 },
    timeline: {
      tracks: [
        track('title', 0),
        track('captions', 1),
        track('speaker', 2),
        track('speaker-audio', 3, 'audio'),
      ],
      items: [
        clip('A', 'video', 'speaker', 0, 0, 'ga'),
        clip('a', 'audio', 'speaker-audio', 0, 0, 'ga'),
        clip('B', 'video', 'speaker', 60, 300, 'gb'),
        clip('b', 'audio', 'speaker-audio', 60, 300, 'gb'),
        text('cap1', 'captions', 0, 30),
        text('cap2', 'captions', 30, 30),
        text('cap3', 'captions', 60, 20),
        text('cap4', 'captions', 80, 40),
        text('title', 'title', 40, 40),
      ],
      transitions: [],
      keyframes: [],
      markers: [{ id: 'm', frame: 90, label: 'note', color: '#fff' }],
      currentFrame: 0,
      zoomLevel: 1,
      scrollPosition: 0,
    } as unknown as ProjectTimeline,
  } as Project
}

async function ripple(op: Record<string, unknown>) {
  const result = await editProject({
    project: project(),
    ops: [{ op: 'rippleEdge', ...op } as EditOp],
  })
  const items = result.project.timeline!.items as Array<TimelineItem & Record<string, number>>
  const at = (id: string) => {
    const item = items.find((candidate) => candidate.id === id)
    return item ? [item.from, item.durationInFrames] : null
  }
  return { result, items, at, markers: result.project.timeline!.markers }
}

describe('rippleEdge', () => {
  it('shortens a tail: later clips, captions, the spanning title and markers close up', async () => {
    // A's out-point 120 → 100 source frames = 10 timeline frames shorter.
    const { result, items, at, markers } = await ripple({ id: 'a', edge: 'end', sourceFrame: 100 })
    expect(result.results[0]?.detail).toMatchObject({
      id: 'a',
      frames: -10,
      sourceEnd: 100,
      linked: ['A'],
    })
    expect(at('a')).toEqual([0, 50])
    expect(at('A')).toEqual([0, 50])
    expect(items.find((i) => i.id === 'A')?.sourceEnd).toBe(100)
    // The other bound stays put (a lone sourceEnd update used to zero sourceStart).
    expect(items.find((i) => i.id === 'A')?.sourceStart).toBe(0)
    expect(items.find((i) => i.id === 'b')?.sourceStart).toBe(300)
    expect(items.find((i) => i.id === 'cap2')).toBeDefined()
    expect(at('B')).toEqual([50, 60])
    expect(at('b')).toEqual([50, 60])
    expect(at('cap2')).toEqual([30, 20]) // lost the 50-60 it covered
    expect(at('cap3')).toEqual([50, 20])
    expect(at('title')).toEqual([40, 30]) // spans the join: 10 shorter, one item
    expect(markers?.[0]?.frame).toBe(80)
  })

  it('shortens a head: captions of the cut words go, the rest move up with the speech', async () => {
    // B's in-point 300 → 340 source frames = its first 20 timeline frames (cap3) cut.
    const { result, at } = await ripple({ id: 'b', edge: 'start', sourceFrame: 340 })
    expect(result.results[0]?.detail).toMatchObject({
      frames: -20,
      sourceStart: 340,
      removed: ['cap3'],
    })
    expect(at('b')).toEqual([60, 40])
    expect(at('B')).toEqual([60, 40])
    expect(at('cap3')).toBeNull()
    expect(at('cap4')).toEqual([60, 40])
    expect(at('title')).toEqual([40, 20]) // covered 60-80, which is gone
  })

  it('lengthens the last clip: both bounds right, captions before the edge untouched', async () => {
    const { at, items, markers } = await ripple({ id: 'b', edge: 'end', frames: 6 })
    expect(items.find((i) => i.id === 'b')?.sourceStart).toBe(300)
    expect(items.find((i) => i.id === 'b')?.sourceEnd).toBe(432)
    expect(at('b')).toEqual([60, 66])
    expect(at('cap4')).toEqual([80, 40]) // ended with the clip: the added tail is new audio
    expect(markers?.[0]?.frame).toBe(90)
  })

  it('lengthens a tail in the middle: later items move back, the spanning title stretches', async () => {
    const { at, items, markers } = await ripple({ id: 'a', edge: 'end', frames: 6 })
    expect(items.find((i) => i.id === 'B')?.sourceStart).toBe(300)
    expect(at('a')).toEqual([0, 66])
    expect(at('B')).toEqual([66, 60])
    expect(at('cap3')).toEqual([66, 20])
    expect(at('title')).toEqual([40, 46])
    expect(markers?.[0]?.frame).toBe(96)
  })

  it('lengthens a head from earlier source', async () => {
    const { items, at } = await ripple({ id: 'b', edge: 'start', sourceFrame: 280 })
    expect(at('b')).toEqual([60, 70])
    expect(items.find((i) => i.id === 'b')?.sourceStart).toBe(280)
    expect(at('cap3')).toEqual([70, 20])
    expect(at('title')).toEqual([40, 50])
  })

  it('rippleDelete removes a clip with its captions and closes the gap', async () => {
    const result = await editProject({
      project: project(),
      ops: [{ op: 'rippleDelete', id: 'a' } as EditOp],
    })
    const items = result.project.timeline!.items
    const at = (id: string) => {
      const item = items.find((candidate) => candidate.id === id)
      return item ? [item.from, item.durationInFrames] : null
    }
    expect(at('a')).toBeNull()
    expect(at('A')).toBeNull()
    expect(at('cap1')).toBeNull()
    expect(at('cap2')).toBeNull()
    expect(at('B')).toEqual([0, 60])
    expect(at('cap3')).toEqual([0, 20])
    expect(at('title')).toEqual([0, 20])
    expect(result.project.timeline!.markers?.[0]?.frame).toBe(30)
  })

  it('refuses edits past the media and on non-clips', async () => {
    await expect(ripple({ id: 'a', edge: 'start', frames: 5 })).rejects.toThrow(/before its start/)
    await expect(ripple({ id: 'cap1', edge: 'end', frames: 5 })).rejects.toThrow(/video and audio/)
    await expect(ripple({ id: 'a', edge: 'end' })).rejects.toThrow(/exactly one/)
  })
})
