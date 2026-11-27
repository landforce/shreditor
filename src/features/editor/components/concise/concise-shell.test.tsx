import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

const mocks = vi.hoisted(() => ({
  resizeCallbacks: [] as Array<(entries: unknown[]) => void>,
  editorState: {
    leftSidebarOpen: true,
    activeTab: 'media',
    sidebarWidth: 320,
    setLeftSidebarOpen: vi.fn(),
  },
}))

vi.mock('@/components/ui/resizable', () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizableHandle: () => <div data-testid="resizable-handle" />,
}))
vi.mock('@/app/error-boundary', () => ({
  ErrorBoundary: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/shared/state/editor', () => ({
  useEditorStore: (selector: (state: typeof mocks.editorState) => unknown) =>
    selector(mocks.editorState),
}))
vi.mock('@/features/editor/deps/timeline-ui', () => ({
  importTimeline: vi.fn().mockResolvedValue({ Timeline: () => <div data-testid="timeline" /> }),
}))
vi.mock('../preview-area', () => ({
  PreviewArea: ({ chrome, compact }: { chrome?: string; compact?: boolean }) => (
    <div data-testid="preview-area" data-chrome={chrome} data-compact={String(compact)} />
  ),
}))
vi.mock('../media-sidebar', () => ({
  MediaSidebar: () => <div data-testid="media-sidebar" />,
}))
vi.mock('./context-panel', () => ({
  ConciseContextPanel: () => <div data-testid="context-panel" />,
}))
vi.mock('./media-bin', () => ({
  ConciseMediaBin: () => <div data-testid="media-bin" />,
}))

import { ConciseShell } from './concise-shell'
import { useSelectionStore } from '@/shared/state/selection'

const project = { width: 1080, height: 1920, fps: 30 }

function setWidth(width: number) {
  act(() => {
    for (const callback of mocks.resizeCallbacks) {
      callback([{ contentRect: { width, height: 880 } }])
    }
  })
}

describe('ConciseShell', () => {
  beforeEach(() => {
    mocks.resizeCallbacks.length = 0
    mocks.editorState.leftSidebarOpen = true
    mocks.editorState.activeTab = 'media'
    mocks.editorState.setLeftSidebarOpen.mockClear()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: (entries: unknown[]) => void) {
          mocks.resizeCallbacks.push(callback)
        }
        observe() {}
        disconnect() {}
      },
    )
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('puts the media bin beside the preview when narrow too, with no strip', async () => {
    render(<ConciseShell project={project} />)
    setWidth(740)

    expect(screen.getAllByTestId('media-bin')).toHaveLength(1)
    expect(screen.getByTestId('preview-area')).toHaveAttribute('data-compact', 'true')
    expect(screen.getByTestId('preview-area')).toHaveAttribute('data-chrome', 'concise')
    expect(await screen.findByTestId('context-panel')).toBeInTheDocument()
    expect(await screen.findByTestId('timeline')).toBeInTheDocument()
  })

  it('narrow: the selection card takes the place of the bin while something is selected', () => {
    render(<ConciseShell project={project} />)
    setWidth(740)
    const binBox = () => screen.getByTestId('media-bin').closest('.editor-panel > div')!
    expect(binBox()).not.toHaveClass('hidden')
    act(() => useSelectionStore.setState({ selectedItemIds: ['clip'] }))
    expect(binBox()).toHaveClass('hidden')
    act(() => useSelectionStore.setState({ selectedItemIds: [] }))
    expect(binBox()).not.toHaveClass('hidden')
  })

  it('wide: the card stacks over the bin, which stays shown', () => {
    render(<ConciseShell project={project} />)
    setWidth(1600)
    act(() => useSelectionStore.setState({ selectedItemIds: ['clip'] }))
    expect(screen.getByTestId('media-bin').closest('.editor-panel > div')).not.toHaveClass('hidden')
    act(() => useSelectionStore.setState({ selectedItemIds: [] }))
  })

  it('puts the media bin beside the preview when wide', () => {
    render(<ConciseShell project={project} />)
    setWidth(1600)

    expect(screen.getAllByTestId('media-bin')).toHaveLength(1)
    expect(screen.getByTestId('preview-area')).toHaveAttribute('data-compact', 'false')
  })

  it('closes the full media sidebar on mount (the bin replaces it)', () => {
    render(<ConciseShell project={project} />)

    expect(mocks.editorState.setLeftSidebarOpen).toHaveBeenCalledWith(false)
  })

  it('shows the media sidebar drawer only for a non-media tab', () => {
    const { unmount } = render(<ConciseShell project={project} />)
    expect(screen.queryByTestId('media-sidebar')).not.toBeInTheDocument()
    unmount()

    mocks.editorState.activeTab = 'text'
    render(<ConciseShell project={project} />)
    expect(screen.getByTestId('media-sidebar')).toBeInTheDocument()
  })
})
