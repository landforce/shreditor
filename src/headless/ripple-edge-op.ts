/**
 * `rippleEdge`: move one edge of a video or audio clip (and its linked
 * companion) and ripple, so fixing a cut is one op instead of a rebuild.
 *
 * The content follows the edit, not just the clip: lengthening or shortening
 * a clip's head or tail adds or removes a stretch of content at that edge.
 * On every sync-locked track, what sat in a removed stretch goes (captions of
 * words that were cut), what spans it gets shorter (a title over the join),
 * and everything later moves up; an added stretch pushes later items back and
 * stretches what spans the edge. Markers move with the content.
 */
import type { TimelineItem } from '@/types/timeline'
import { useItemsStore } from '@/features/timeline/stores/items-store'
import { useMarkersStore } from '@/features/timeline/stores/markers-store'
import { useTimelineSettingsStore } from '@/features/timeline/stores/timeline-settings-store'
import { removeItems } from '@/features/timeline/stores/timeline-actions'

type Edge = 'start' | 'end'

/** Items with no source window: stretching them is free. */
const STRETCHABLE = new Set(['text', 'shape', 'image', 'adjustment'])

const endOf = (item: TimelineItem) => item.from + item.durationInFrames

interface SourceWindow {
  sourceStart?: number
  sourceEnd?: number
  sourceFps?: number
  speed?: number
}

/** Source frames per timeline frame for a clip with a source window. */
function ratioOf(item: TimelineItem, fps: number): number {
  const w = item as TimelineItem & SourceWindow
  return ((w.sourceFps || fps) * (w.speed || 1)) / fps
}

const hasSource = (item: TimelineItem) =>
  (item.type === 'video' || item.type === 'audio') &&
  (item as TimelineItem & SourceWindow).sourceStart !== undefined

/** Change a clip's length at one edge by `delta` timeline frames, keeping its `from`. */
function resizeAtEdge(item: TimelineItem, edge: Edge, delta: number, fps: number) {
  const w = item as TimelineItem & SourceWindow
  const updates: Partial<TimelineItem> & SourceWindow = {
    durationInFrames: item.durationInFrames + delta,
  }
  if (hasSource(item)) {
    const ratio = ratioOf(item, fps)
    const start = w.sourceStart ?? 0
    const end = w.sourceEnd ?? start + item.durationInFrames * ratio
    // Both bounds always: the store reads a lone sourceEnd as a legacy clip and zeroes sourceStart.
    updates.sourceStart = edge === 'start' ? Math.round(start - delta * ratio) : start
    updates.sourceEnd = edge === 'end' ? Math.round(end + delta * ratio) : end
  }
  useItemsStore.getState()._updateItem(item.id, updates as Partial<TimelineItem>)
}

/** The clip and the items linked to it (a video and its own audio). */
function linkedGroup(item: TimelineItem): TimelineItem[] {
  if (!item.linkedGroupId) return [item]
  return useItemsStore
    .getState()
    .items.filter((candidate) => candidate.linkedGroupId === item.linkedGroupId)
}

/** Tracks a ripple reaches: the group's own tracks and every sync-locked one. */
function rippleTracks(group: TimelineItem[]): Set<string> {
  const ids = new Set(group.map((item) => item.trackId))
  for (const track of useItemsStore.getState().tracks)
    if (track.syncLock !== false) ids.add(track.id)
  return ids
}

type StretchFate = 'keep' | 'remove' | { from: number }

/**
 * What taking [at, stop) out does to one item: nothing (before it), remove
 * (inside it), or its new `from` after it has been trimmed to fit.
 */
function cutStretchFrom(item: TimelineItem, at: number, stop: number, fps: number): StretchFate {
  const end = endOf(item)
  if (end <= at) return 'keep'
  if (item.from >= stop) return { from: item.from - (stop - at) }
  if (item.from >= at && end <= stop) return 'remove'
  if (item.from < at) {
    // Starts before the stretch: loses the part of it it covers.
    resizeAtEdge(item, 'end', -(Math.min(end, stop) - at), fps)
    return 'keep'
  }
  // Starts inside the stretch, ends after it: its head goes, it starts at `at`.
  const cut = stop - item.from
  resizeAtEdge(item, STRETCHABLE.has(item.type) ? 'end' : 'start', -cut, fps)
  return { from: at }
}

/** Take [at, at + len) out of every other item on the reached tracks. */
function removeStretch(
  at: number,
  len: number,
  skip: Set<string>,
  tracks: Set<string>,
  fps: number,
) {
  const doomed: string[] = []
  const moves: Array<{ id: string; from: number }> = []
  for (const item of useItemsStore.getState().items) {
    if (skip.has(item.id) || !tracks.has(item.trackId)) continue
    const fate = cutStretchFrom(item, at, at + len, fps)
    if (fate === 'remove') doomed.push(item.id)
    else if (fate !== 'keep') moves.push({ id: item.id, from: fate.from })
  }
  if (moves.length) useItemsStore.getState()._moveItems(moves)
  if (doomed.length) removeItems(doomed)
  return doomed
}

/** Open [at, at + len) on the reached tracks: later items move back, spanning ones stretch. */
function insertStretch(
  at: number,
  len: number,
  skip: Set<string>,
  tracks: Set<string>,
  fps: number,
) {
  const moves: Array<{ id: string; from: number }> = []
  const unstretched: string[] = []
  for (const item of useItemsStore.getState().items) {
    if (skip.has(item.id) || !tracks.has(item.trackId)) continue
    if (item.from >= at) moves.push({ id: item.id, from: item.from + len })
    else if (endOf(item) > at) {
      if (STRETCHABLE.has(item.type)) resizeAtEdge(item, 'end', len, fps)
      else unstretched.push(item.id)
    }
  }
  // Latest first, so nothing passes over a neighbour on its way.
  moves.sort((a, b) => b.from - a.from)
  if (moves.length) useItemsStore.getState()._moveItems(moves)
  return unstretched
}

function shiftMarkers(at: number, delta: number) {
  const markers = useMarkersStore.getState().markers
  if (!markers.some((m) => m.frame >= at)) return
  useMarkersStore
    .getState()
    .setMarkers(
      markers.map((m) =>
        m.frame < at
          ? m
          : { ...m, frame: delta < 0 && m.frame < at - delta ? at : m.frame + delta },
      ),
    )
}

export interface RippleEdgeInput {
  id: string
  edge: Edge
  /** The edge's new source frame (at the clip's source fps). */
  sourceFrame?: number
  /** Or: timeline frames to lengthen (+) or shorten (-) the clip by at that edge. */
  frames?: number
}

/** The clip's source window and source frames per timeline frame. */
function windowOf(item: TimelineItem, fps: number) {
  const w = item as TimelineItem & SourceWindow
  const ratio = ratioOf(item, fps)
  const sourceStart = w.sourceStart ?? 0
  const sourceEnd = w.sourceEnd ?? sourceStart + item.durationInFrames * ratio
  return { ratio, sourceStart, sourceEnd }
}

/** Timeline frames of media beyond the edge (unknown after the end: unlimited). */
function mediaRoom(item: TimelineItem, edge: Edge, win: ReturnType<typeof windowOf>): number {
  if (edge === 'start') return win.sourceStart / win.ratio
  const total = (item as TimelineItem & { sourceDuration?: number }).sourceDuration
  return total ? (total - win.sourceEnd) / win.ratio : Infinity
}

/** The edge move in timeline frames (+ longer), refused when the media or the clip can't take it. */
function edgeDelta(item: TimelineItem, input: RippleEdgeInput, fps: number) {
  const win = windowOf(item, fps)
  const target = input.sourceFrame ?? 0
  const fromSource = input.edge === 'end' ? target - win.sourceEnd : win.sourceStart - target
  const delta = input.frames ?? Math.round(fromSource / win.ratio)
  if (item.durationInFrames + delta < 1)
    throw new Error(
      `rippleEdge would leave ${item.id} with no frames (${delta} of ${item.durationInFrames})`,
    )
  const room = mediaRoom(item, input.edge, win)
  if (delta > room + 0.25)
    throw new Error(
      `rippleEdge: ${item.id} has only ${Math.floor(room)} frames of media ${input.edge === 'end' ? 'after its end' : 'before its start'}`,
    )
  return { delta, sourceStart: win.sourceStart, sourceEnd: win.sourceEnd }
}

export function runRippleEdge(item: TimelineItem, input: RippleEdgeInput) {
  if (item.type !== 'video' && item.type !== 'audio')
    throw new Error(`rippleEdge works on video and audio clips; ${item.id} is ${item.type}`)
  const fps = useTimelineSettingsStore.getState().fps || 30
  const { delta, sourceStart, sourceEnd } = edgeDelta(item, input, fps)
  if (delta === 0) return { id: item.id, edge: input.edge, frames: 0, sourceStart, sourceEnd }
  const { removed, unstretched, group } = rippleBy(item, input.edge, delta, fps)
  const after = useItemsStore.getState().itemById[item.id]! as TimelineItem & SourceWindow
  return {
    id: item.id,
    edge: input.edge,
    frames: delta,
    sourceStart: after.sourceStart,
    sourceEnd: after.sourceEnd,
    from: after.from,
    durationInFrames: after.durationInFrames,
    ...(group.length > 1 ? { linked: group.filter((m) => m.id !== item.id).map((m) => m.id) } : {}),
    ...(removed.length ? { removed } : {}),
    // Media spanning a lengthened edge keeps its frames: look at these.
    ...(unstretched.length ? { unstretched } : {}),
  }
}

/** Resize the clip's group at one edge by `delta` and move the content around it. */
function rippleBy(item: TimelineItem, edge: Edge, delta: number, fps: number) {
  const group = linkedGroup(item)
  const skip = new Set(group.map((member) => member.id))
  const tracks = rippleTracks(group)
  // Where the content changes: the head of the clip, or its tail.
  const at = edge === 'start' ? item.from : endOf(item) + Math.min(0, delta)
  let removed: string[] = []
  let unstretched: string[] = []
  if (delta < 0) {
    for (const member of group) resizeAtEdge(member, edge, delta, fps)
    removed = removeStretch(at, -delta, skip, tracks, fps)
  } else {
    unstretched = insertStretch(at, delta, skip, tracks, fps)
    for (const member of linkedGroup(useItemsStore.getState().itemById[item.id]!))
      resizeAtEdge(member, edge, delta, fps)
  }
  shiftMarkers(at, delta)
  useTimelineSettingsStore.getState().markDirty()

  return { removed, unstretched, group }
}

/**
 * `rippleDelete`: remove a clip (and its linked companion) and close the gap
 * the way `rippleEdge` does: what sat over it on sync-locked tracks goes
 * (captions of its words), what spans it gets shorter, and everything later
 * moves up, markers too.
 */
export function runRippleDelete(item: TimelineItem) {
  const fps = useTimelineSettingsStore.getState().fps || 30
  const group = linkedGroup(item)
  const tracks = rippleTracks(group)
  const at = item.from
  const len = item.durationInFrames
  removeItems(group.map((member) => member.id))
  const removed = removeStretch(at, len, new Set(), tracks, fps)
  shiftMarkers(at, -len)
  useTimelineSettingsStore.getState().markDirty()
  return {
    id: item.id,
    frames: -len,
    removed: [...group.map((member) => member.id), ...removed],
  }
}
