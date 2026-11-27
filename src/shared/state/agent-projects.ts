import { useEffect } from 'react'
import { create } from 'zustand'
import { listAgentProjects, type AgentProject } from '@/infrastructure/storage'
import { createLogger } from '@/shared/logging/logger'
import { setCutFollowGate, siblingCutIds, type CutPublish } from './cuts'

const logger = createLogger('AgentProjects')

/** How often the list is re-read: agent work elsewhere, new passes. */
const POLL_MS = 10_000
/** Projects with agent work this recent are listed. */
const AGENT_PROJECTS_WINDOW_MS = 24 * 60 * 60_000
const FOLLOW_KEY = 'shreditor.followAgentPublishes'

function readFollowSetting(): boolean {
  try {
    return localStorage.getItem(FOLLOW_KEY) !== 'false'
  } catch {
    return true
  }
}

interface AgentProjectsState {
  projectId: string | null
  /** One entry per cut group, newest agent work first; the open project's group is left out. */
  others: AgentProject[]
  /** Each project's last publish when this editor first saw it. */
  seenPublish: Record<string, string | null>
  /** Projects in `others` with a pass published since this editor opened. */
  fresh: string[]
  /** Another project the agent just published to: the switcher goes there. */
  follow: CutPublish | null
  /** Publishes up to this time (ms) are old news. */
  followAfter: number
  /** "Follow agent publishes": switch cuts and projects when the agent publishes. */
  followEnabled: boolean
  setFollowEnabled: (enabled: boolean) => void
  load: (projectId: string | null) => Promise<void>
  refresh: () => Promise<void>
}

/** The newest-worked project of each cut group, minus the open project's group. */
export function groupAgentProjects(list: AgentProject[], openGroup: string | null): AgentProject[] {
  const byGroup = new Map<string, AgentProject>()
  for (const entry of list) {
    if (entry.group === openGroup) continue
    if (!byGroup.has(entry.group)) byGroup.set(entry.group, entry)
  }
  return [...byGroup.values()]
}

export const useAgentProjectsStore = create<AgentProjectsState>()((set, get) => ({
  projectId: null,
  others: [],
  seenPublish: {},
  fresh: [],
  follow: null,
  followAfter: 0,
  followEnabled: readFollowSetting(),

  setFollowEnabled: (enabled) => {
    try {
      localStorage.setItem(FOLLOW_KEY, String(enabled))
    } catch {
      // Private window or blocked storage: the setting lasts this session.
    }
    set({ followEnabled: enabled, follow: null })
  },

  load: async (projectId) => {
    set({
      projectId,
      others: [],
      seenPublish: {},
      fresh: [],
      follow: null,
      followAfter: Date.now(),
    })
    if (projectId) await get().refresh()
  },

  refresh: async () => {
    const projectId = get().projectId
    if (!projectId) return
    try {
      const list = await listAgentProjects(AGENT_PROJECTS_WINDOW_MS)
      if (get().projectId !== projectId) return
      const openGroup = list.find((entry) => entry.id === projectId)?.group ?? projectId
      const others = groupAgentProjects(list, openGroup).filter(
        (entry) => !siblingCutIds().includes(entry.id),
      )
      const seenPublish = { ...get().seenPublish }
      for (const entry of list)
        if (!(entry.id in seenPublish)) seenPublish[entry.id] = entry.publishedAt
      const fresh = others
        .filter((entry) => entry.publishedAt && entry.publishedAt !== seenPublish[entry.id])
        .map((entry) => entry.id)
      set({ others, seenPublish, fresh })
    } catch (error) {
      logger.warn('Reading the agent projects failed', error)
    }
  },
}))

setCutFollowGate(() => useAgentProjectsStore.getState().followEnabled)

/** The other projects to watch for publishes, for the editor-state heartbeat (`projects`). */
export function agentProjectIds(): string[] {
  return useAgentProjectsStore.getState().others.map((entry) => entry.id)
}

const isPublish = (value: unknown): value is CutPublish =>
  typeof (value as CutPublish | null)?.projectId === 'string' &&
  typeof (value as CutPublish).endedAt === 'string'

/**
 * The heartbeat reply's `agentPublish`: a publish into another listed project,
 * newer than the editor's load (or the last one followed), becomes `follow`
 * when following is on. Off, the project still gets its "new pass" mark.
 */
export function receiveAgentPublish(value: unknown): void {
  if (!isPublish(value)) return
  const state = useAgentProjectsStore.getState()
  const at = Date.parse(value.endedAt)
  if (!agentProjectIds().includes(value.projectId) || !(at > state.followAfter)) return
  useAgentProjectsStore.setState({ followAfter: at })
  void state.refresh()
  if (state.followEnabled) useAgentProjectsStore.setState({ follow: value })
}

/** Load the agent's other projects; re-read them on focus and every few seconds. */
export function useAgentProjectsSync(projectId: string): void {
  useEffect(() => {
    void useAgentProjectsStore.getState().load(projectId)
    const refresh = () => void useAgentProjectsStore.getState().refresh()
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(refresh, POLL_MS)
    return () => {
      window.removeEventListener('focus', refresh)
      window.clearInterval(timer)
    }
  }, [projectId])
}
