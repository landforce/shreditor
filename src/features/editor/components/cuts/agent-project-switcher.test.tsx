import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { AgentProject } from '@/infrastructure/storage'

const storage = vi.hoisted(() => ({
  listAgentProjects: vi.fn(async (): Promise<AgentProject[]> => []),
}))
const navigate = vi.hoisted(() => vi.fn())

vi.mock('@/infrastructure/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/infrastructure/storage')>()),
  ...storage,
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate,
}))

const { AgentProjectSwitcher } = await import('./agent-project-switcher')
const { useAgentProjectsStore, receiveAgentPublish, groupAgentProjects } =
  await import('@/shared/state/agent-projects')
const { useCutsStore, receiveCutPublish } = await import('@/shared/state/cuts')
const { agentProjectOf } = await import('@/infrastructure/storage/workspace-fs/agent-projects')
const { useTimelineStore } = await import('@/features/editor/deps/timeline-store')

const entry = (id: string, extra: Partial<AgentProject> = {}): AgentProject => ({
  id,
  name: `Video ${id}`,
  group: id,
  working: false,
  label: null,
  publishedAt: null,
  lastAt: 1,
  ...extra,
})

const renderSwitcher = (projectId = 'v1') =>
  render(
    <AgentProjectSwitcher
      projectId={projectId}
      projectName="Video v1"
      onSave={async () => undefined}
    />,
  )

const openMenu = () =>
  fireEvent.pointerDown(screen.getByTestId('agent-project-switcher'), {
    button: 0,
    ctrlKey: false,
    pointerType: 'mouse',
  })

describe('agentProjectOf', () => {
  const project = { id: 'p', name: 'P' } as Parameters<typeof agentProjectOf>[0]
  const now = Date.parse('2026-11-26T12:00:00Z')

  it('is null without agent activity', () => {
    expect(agentProjectOf(project, null, now)).toBeNull()
  })

  it('reads a live pass as working and a stale one as not', () => {
    const live = {
      state: 'working',
      startedAt: '2026-11-26T11:58:00Z',
      heartbeatAt: '2026-11-26T11:59:00Z',
    }
    expect(agentProjectOf(project, live, now)?.working).toBe(true)
    const stale = {
      ...live,
      heartbeatAt: '2026-11-26T11:00:00Z',
      startedAt: '2026-11-26T11:00:00Z',
    }
    expect(agentProjectOf(project, stale, now)?.working).toBe(false)
  })

  it('keeps the publish time only for a published pass', () => {
    const done = { state: 'idle', ended: 'done', endedAt: '2026-11-26T11:00:00Z' }
    expect(agentProjectOf(project, done, now)?.publishedAt).toBeNull()
    const published = { ...done, ended: 'published' }
    expect(agentProjectOf(project, published, now)?.publishedAt).toBe('2026-11-26T11:00:00Z')
  })
})

describe('groupAgentProjects', () => {
  it('keeps the newest of each cut group and drops the open one', () => {
    const list = [
      entry('a2', { group: 'a' }),
      entry('a1', { group: 'a' }),
      entry('b'),
      entry('open'),
    ]
    expect(groupAgentProjects(list, 'open').map((e) => e.id)).toEqual(['a2', 'b'])
  })
})

describe('AgentProjectSwitcher', () => {
  beforeEach(() => {
    navigate.mockReset()
    storage.listAgentProjects.mockReset()
    localStorage.clear()
    useAgentProjectsStore.setState({
      projectId: null,
      others: [],
      fresh: [],
      follow: null,
      followEnabled: true,
    })
    useCutsStore.setState({ projectId: null, group: null, seenPasses: {}, fresh: [], follow: null })
    useTimelineStore.setState({ isDirty: false })
  })

  it('stays hidden when the agent has worked on no other video', async () => {
    storage.listAgentProjects.mockResolvedValue([entry('v1')])
    renderSwitcher()
    await waitFor(() => expect(storage.listAgentProjects).toHaveBeenCalled())
    expect(screen.queryByTestId('agent-project-switcher')).toBeNull()
  })

  it('lists the other videos with their marks and switches to one', async () => {
    storage.listAgentProjects.mockResolvedValue([
      entry('v2', { working: true }),
      entry('v3', { publishedAt: '2026-11-26T10:00:00Z' }),
      entry('v1'),
    ])
    renderSwitcher()
    const trigger = await screen.findByTestId('agent-project-switcher')
    expect(trigger).toHaveTextContent('3')
    openMenu()
    const options = await screen.findAllByTestId('agent-project-option')
    expect(options.map((o) => o.textContent)).toEqual(['Video v2working', 'Video v3'])
    fireEvent.click(options[1]!)
    expect(navigate).toHaveBeenCalledWith({ to: '/editor/$projectId', params: { projectId: 'v3' } })
  })

  it('marks a video that got a pass after the editor opened', async () => {
    storage.listAgentProjects.mockResolvedValue([entry('v2'), entry('v1')])
    renderSwitcher()
    await screen.findByTestId('agent-project-switcher')
    storage.listAgentProjects.mockResolvedValue([
      entry('v2', { publishedAt: '2026-11-26T12:00:00Z' }),
      entry('v1'),
    ])
    await act(() => useAgentProjectsStore.getState().refresh())
    expect(screen.getByTestId('agent-project-fresh')).toBeInTheDocument()
  })

  it('follows a publish into another video, and stays put when following is off', async () => {
    storage.listAgentProjects.mockResolvedValue([entry('v2'), entry('v1')])
    renderSwitcher()
    await screen.findByTestId('agent-project-switcher')
    const later = new Date(Date.now() + 60_000).toISOString()

    act(() => useAgentProjectsStore.getState().setFollowEnabled(false))
    act(() => receiveAgentPublish({ projectId: 'v2', label: 'Pass 2', endedAt: later }))
    expect(navigate).not.toHaveBeenCalled()
    expect(localStorage.getItem('shreditor.followAgentPublishes')).toBe('false')

    act(() => useAgentProjectsStore.getState().setFollowEnabled(true))
    const evenLater = new Date(Date.now() + 120_000).toISOString()
    act(() => receiveAgentPublish({ projectId: 'v2', label: 'Pass 3', endedAt: evenLater }))
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: '/editor/$projectId',
        params: { projectId: 'v2' },
      }),
    )
  })

  it('ignores a publish into a project it does not list', async () => {
    storage.listAgentProjects.mockResolvedValue([entry('v2'), entry('v1')])
    renderSwitcher()
    await screen.findByTestId('agent-project-switcher')
    act(() =>
      receiveAgentPublish({
        projectId: 'elsewhere',
        label: null,
        endedAt: new Date(Date.now() + 1e5).toISOString(),
      }),
    )
    expect(useAgentProjectsStore.getState().follow).toBeNull()
  })

  it('the toggle also stops following cuts', () => {
    useCutsStore.setState({
      projectId: 'main',
      followAfter: 0,
      group: {
        groupId: 'main',
        groupName: 'W',
        cuts: [
          {
            id: 'main',
            name: 'W',
            label: 'Main',
            main: true,
            order: 0,
            width: 1,
            height: 1,
            aspect: '1:1',
            lastPass: null,
          },
          {
            id: 'hook',
            name: 'W · Hook',
            label: 'Hook',
            main: false,
            order: 1,
            width: 1,
            height: 1,
            aspect: '1:1',
            lastPass: null,
          },
        ],
      },
    })
    useAgentProjectsStore.getState().setFollowEnabled(false)
    receiveCutPublish({ projectId: 'hook', label: null, endedAt: '2026-11-26T12:00:00Z' })
    expect(useCutsStore.getState().follow).toBeNull()
    useAgentProjectsStore.getState().setFollowEnabled(true)
    receiveCutPublish({ projectId: 'hook', label: null, endedAt: '2026-11-26T12:01:00Z' })
    expect(useCutsStore.getState().follow?.projectId).toBe('hook')
  })
})
