/**
 * Projects the agent has worked on lately, for the editor's project switcher:
 * one entry per project whose `agent/activity.json` (server/agent-activity.mjs)
 * moved within the window, newest first. An agent editing several videos at
 * once (or one per subagent) shows up here, so the user can hop between them.
 */

import type { Project } from '@/types/project'
import { cutGroupOf } from '@/shared/projects/cuts.mjs'
import { requireWorkspaceRoot } from './root'
import { readJson } from './fs-primitives'
import { projectDir } from './paths'
import { getAllProjects } from './projects'

/** Same as STALE_AFTER_MS in server/agent-activity.mjs: older work reads as idle. */
const STALE_AFTER_MS = 10 * 60_000

export interface AgentProject {
  id: string
  name: string
  /** The cut group id (a lone project is its own group). */
  group: string
  /** The agent is mid-pass on it now. */
  working: boolean
  /** The pass label: the one in progress, else the last one. */
  label: string | null
  /** When the agent last published a pass here (ISO), or null. */
  publishedAt: string | null
  /** The newest sign of agent work here (ms). */
  lastAt: number
}

interface ActivityRecord {
  state?: unknown
  label?: unknown
  ended?: unknown
  startedAt?: unknown
  heartbeatAt?: unknown
  endedAt?: unknown
}

const time = (value: unknown) => (typeof value === 'string' ? Date.parse(value) || 0 : 0)

async function readActivity(id: string): Promise<ActivityRecord | null> {
  try {
    return await readJson<ActivityRecord>(requireWorkspaceRoot(), [
      ...projectDir(id),
      'agent',
      'activity.json',
    ])
  } catch {
    return null
  }
}

/** The project's agent work as the switcher shows it, or null when there is none. */
export function agentProjectOf(
  project: Project,
  record: ActivityRecord | null,
  now: number,
): AgentProject | null {
  if (!record || typeof record.state !== 'string') return null
  const lastAt = Math.max(time(record.startedAt), time(record.heartbeatAt), time(record.endedAt))
  if (!lastAt) return null
  const heartbeat = time(record.heartbeatAt) || time(record.startedAt)
  return {
    id: project.id,
    name: project.name,
    group: cutGroupOf(project) ?? project.id,
    working: record.state === 'working' && now - heartbeat <= STALE_AFTER_MS,
    label: typeof record.label === 'string' ? record.label : null,
    publishedAt:
      record.ended === 'published' && typeof record.endedAt === 'string' ? record.endedAt : null,
    lastAt,
  }
}

/** Projects with agent work within `windowMs` of now, newest first. */
export async function listAgentProjects(
  windowMs: number,
  now = Date.now(),
): Promise<AgentProject[]> {
  const projects = await getAllProjects()
  const entries = await Promise.all(
    projects.map(async (project) => agentProjectOf(project, await readActivity(project.id), now)),
  )
  return entries
    .filter((entry): entry is AgentProject => entry !== null && now - entry.lastAt <= windowMs)
    .sort((a, b) => b.lastAt - a.lastAt)
}
