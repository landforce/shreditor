import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  BookOpen,
  Bug,
  ChevronDown,
  Download,
  FolderArchive,
  Check,
  Keyboard,
  ListVideo,
  Save,
  Settings,
  Sparkles,
  Video,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useEditorStore } from '@/shared/state/editor'
import { isConciseWorkspace } from '@/config/editor-workspaces'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { LocalInferenceStatusPill } from './local-inference-status-pill'
import { ProjectDebugPanel } from './project-debug-panel'
import { SettingsDialog } from './settings-dialog'
import { ShortcutsDialog } from './shortcuts-dialog'
import { UnsavedChangesDialog } from './unsaved-changes-dialog'
import { WorkspaceSwitcher } from './workspace-switcher'
import { WhatsNewDialog } from './whats-new-dialog'
import { FormatChip } from './format-panel/format-chip'
import { CutSwitcher } from './cuts/cut-switcher'
import { AgentProjectSwitcher } from './cuts/agent-project-switcher'
import { hasUnseenChangelog } from './whats-new-seen'
import { EDITOR_LAYOUT_CSS_VALUES } from '@/config/editor-layout'
import { cn } from '@/shared/ui/cn'
import { LanguageSwitcher } from '@/shared/ui/language-switcher'
import { changeAppLanguage } from '@/i18n'
import { SUPPORTED_LANGUAGES } from '@/i18n/languages'
import { useDebugStore } from '@/features/editor/stores/debug-store'
import { useItemsStore, useTimelineStore } from '@/features/editor/deps/timeline-store'
import { useMediaLibraryStore } from '@/features/editor/deps/media-library'

const SAVE_ANIMATION_MIN_MS = 1800

const SaveDirtyIndicator = memo(function SaveDirtyIndicator() {
  const isDirty = useTimelineStore((state) => state.isDirty)
  return isDirty ? (
    <span className="absolute -right-1 -top-1 h-2 w-2 animate-pulse rounded-full bg-orange-600" />
  ) : null
})

/** Concise | Full: the two editor views, shown in both layouts. */
const ViewModeSwitch = memo(function ViewModeSwitch({ concise }: { concise: boolean }) {
  const { t } = useTranslation()
  const setWorkspace = useEditorStore((state) => state.setWorkspace)
  const options = [
    { id: 'concise' as const, active: concise, label: t('editor.concise.shell.viewConcise') },
    { id: 'edit' as const, active: !concise, label: t('editor.concise.shell.viewFull') },
  ]
  return (
    <div
      role="group"
      aria-label={t('editor.concise.shell.viewLabel')}
      className="flex items-center gap-0.5 rounded-md bg-muted p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={option.active}
          onClick={() => setWorkspace(option.id)}
          className={cn(
            'flex h-7 items-center rounded-[5px] px-3 text-xs font-medium transition-colors',
            option.active
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
})

function formatProjectDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = Math.round(seconds % 60)
  return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`
}

interface ToolbarProps {
  projectId: string
  project: {
    id: string
    name: string
    width: number
    height: number
    fps: number
  }
  onSave?: () => Promise<void>
  onExport?: () => void
  onExportBundle?: () => void
  onOpenRenderQueue?: () => void
  /** Number of queued + rendering jobs, shown as a badge on the queue button. */
  renderQueueCount?: number
}

interface ToolbarMenuActions {
  hasUnseenWhatsNew: boolean
  onOpenWhatsNew: () => void
  onOpenSettings: () => void
  onOpenShortcuts: () => void
}

/** The concise layout folds docs, what's new, settings, shortcuts and language into one menu. */
function ConciseSettingsMenu({
  hasUnseenWhatsNew,
  onOpenWhatsNew: openWhatsNew,
  onOpenSettings,
  onOpenShortcuts,
}: ToolbarMenuActions) {
  const { t, i18n: i18nInstance } = useTranslation()
  const currentLanguage = i18nInstance.resolvedLanguage ?? i18nInstance.language
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className="h-7 w-7 relative"
          aria-label={t('editor.concise.shell.settingsMenu')}
          data-tooltip={t('editor.concise.shell.settingsMenu')}
          data-tooltip-side="bottom"
        >
          <Settings className="h-4 w-4" />
          {hasUnseenWhatsNew && (
            <span
              className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-primary"
              aria-hidden="true"
            />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onSelect={() => window.open('/docs', '_blank', 'noopener')}>
          <BookOpen className="mr-2 h-4 w-4" />
          {t('editor.concise.shell.docs')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={openWhatsNew}>
          <Sparkles className="mr-2 h-4 w-4" />
          {t('toolbar.whatsNew')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onOpenSettings}>
          <Settings className="mr-2 h-4 w-4" />
          {t('toolbar.settings')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onOpenShortcuts}>
          <Keyboard className="mr-2 h-4 w-4" />
          {t('toolbar.keyboardShortcuts')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[11px] text-muted-foreground">
          {t('language.label')}
        </DropdownMenuLabel>
        {SUPPORTED_LANGUAGES.map((lng) => (
          <DropdownMenuItem
            key={lng.code}
            className="justify-between"
            onSelect={() => {
              void changeAppLanguage(lng.code)
            }}
          >
            {lng.nativeName}
            <Check
              className={cn('h-4 w-4', lng.code === currentLanguage ? 'opacity-100' : 'opacity-0')}
            />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function UtilityButtons({
  hasUnseenWhatsNew,
  onOpenWhatsNew: openWhatsNew,
  onOpenSettings,
  onOpenShortcuts,
}: ToolbarMenuActions) {
  const { t } = useTranslation()
  return (
    <>
      <Button variant="outline" size="icon" className="h-7 w-7" asChild>
        <a
          href="/docs"
          target="_blank"
          rel="noopener noreferrer"
          data-tooltip="User Guide"
          data-tooltip-side="bottom"
          aria-label="User Guide"
        >
          <BookOpen className="h-4 w-4" />
        </a>
      </Button>
      <Button
        variant="outline"
        size="icon"
        className="h-7 w-7 relative"
        onClick={openWhatsNew}
        data-tooltip={t('toolbar.whatsNew')}
        data-tooltip-side="bottom"
        aria-label={t('toolbar.whatsNewAria')}
      >
        <Sparkles className="h-4 w-4" />
        {hasUnseenWhatsNew && (
          <span
            className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-primary"
            aria-hidden="true"
          />
        )}
      </Button>
      <Button
        variant="outline"
        size="icon"
        className="h-7 w-7"
        onClick={onOpenSettings}
        data-tooltip={t('toolbar.settings')}
        data-tooltip-side="bottom"
        aria-label={t('toolbar.settings')}
      >
        <Settings className="h-4 w-4" />
      </Button>
      <Button
        variant="outline"
        size="icon"
        className="h-7 w-7"
        onClick={onOpenShortcuts}
        data-tooltip={t('toolbar.keyboardShortcuts')}
        data-tooltip-side="bottom"
        aria-label={t('toolbar.keyboardShortcutsAria')}
      >
        <Keyboard className="h-4 w-4" />
      </Button>
      <LanguageSwitcher size="sm" align="end" side="bottom" />
    </>
  )
}

function SaveButton({
  concise,
  isSaveAnimating,
  saveAnimationKey,
  onSave,
}: {
  concise: boolean
  isSaveAnimating: boolean
  saveAnimationKey: number
  onSave: () => void
}) {
  const { t } = useTranslation()
  const isDirty = useTimelineStore((state) => state.isDirty)
  return (
    <Button
      variant="outline"
      size="sm"
      className="gap-1.5"
      onClick={onSave}
      aria-label={t('toolbar.saveAria')}
      data-tooltip={
        concise
          ? isDirty
            ? t('editor.concise.shell.unsaved')
            : t('editor.concise.shell.saved')
          : undefined
      }
      data-tooltip-side="bottom"
    >
      <div className="relative">
        {isSaveAnimating ? (
          <SaveAnimationIcon key={saveAnimationKey} className="h-5 w-5" />
        ) : concise ? (
          <span
            className={cn(
              'block h-2 w-2 rounded-full',
              isDirty ? 'bg-orange-600' : 'bg-muted-foreground/40',
            )}
            aria-hidden="true"
          />
        ) : (
          <Save className="h-4 w-4" />
        )}
        {!concise && <SaveDirtyIndicator />}
      </div>
      {concise ? t('editor.concise.shell.save') : t('toolbar.save')}
    </Button>
  )
}

function ProjectSpecs({
  project,
  summary: projectSummary,
}: {
  project: ToolbarProps['project']
  summary: {
    durationSeconds: number
    clipCount: number
    mediaCount: number
    brokenMediaCount: number
  }
}) {
  const { t } = useTranslation()
  return (
    <span className="font-mono text-[11px] text-muted-foreground">
      {t('toolbar.specsDetailed', {
        width: project?.width,
        height: project?.height,
        fps: project?.fps,
        duration: formatProjectDuration(projectSummary.durationSeconds),
        clips: projectSummary.clipCount,
        media: projectSummary.mediaCount,
        missing: projectSummary.brokenMediaCount,
      })}
    </span>
  )
}

export const Toolbar = memo(function Toolbar({
  projectId,
  project,
  onSave,
  onExport,
  onExportBundle,
  onOpenRenderQueue,
  renderQueueCount = 0,
}: ToolbarProps) {
  const navigate = useNavigate()
  const { t } = useTranslation()
  const concise = isConciseWorkspace(useEditorStore((state) => state.workspace))
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false)
  const [showShortcutsDialog, setShowShortcutsDialog] = useState(false)
  const [showSettingsDialog, setShowSettingsDialog] = useState(false)
  const [showWhatsNewDialog, setShowWhatsNewDialog] = useState(false)
  const [hasUnseenWhatsNew, setHasUnseenWhatsNew] = useState(false)
  const [isSaveAnimating, setIsSaveAnimating] = useState(false)
  const [saveAnimationKey, setSaveAnimationKey] = useState(0)
  const saveAnimationTimeoutRef = useRef<number | undefined>(undefined)
  const itemCount = useItemsStore((state) => state.items.length)
  const maxItemEndFrame = useItemsStore((state) => state.maxItemEndFrame)
  const mediaDependencyIds = useItemsStore((state) => state.mediaDependencyIds)
  const brokenMediaIds = useMediaLibraryStore((state) => state.brokenMediaIds)
  const projectSummary = useMemo(() => {
    const projectMediaIds = new Set(mediaDependencyIds)
    return {
      durationSeconds: project.fps > 0 ? maxItemEndFrame / project.fps : 0,
      clipCount: itemCount,
      mediaCount: mediaDependencyIds.length,
      brokenMediaCount: brokenMediaIds.filter((mediaId) => projectMediaIds.has(mediaId)).length,
    }
  }, [brokenMediaIds, itemCount, maxItemEndFrame, mediaDependencyIds, project.fps])

  useEffect(() => {
    setHasUnseenWhatsNew(hasUnseenChangelog())
  }, [])

  useEffect(() => {
    return () => {
      if (saveAnimationTimeoutRef.current !== undefined) {
        window.clearTimeout(saveAnimationTimeoutRef.current)
      }
    }
  }, [])

  const openWhatsNew = () => {
    setHasUnseenWhatsNew(false)
    setShowWhatsNewDialog(true)
  }

  const handleBackClick = () => {
    if (useTimelineStore.getState().isDirty) {
      setShowUnsavedDialog(true)
    } else {
      navigate({ to: '/projects' })
    }
  }

  const handleSave = async () => {
    const startedAt = performance.now()
    const finishSaveAnimation = () => {
      const remainingMs = Math.max(0, SAVE_ANIMATION_MIN_MS - (performance.now() - startedAt))

      saveAnimationTimeoutRef.current = window.setTimeout(() => {
        setIsSaveAnimating(false)
        saveAnimationTimeoutRef.current = undefined
      }, remainingMs)
    }

    if (saveAnimationTimeoutRef.current !== undefined) {
      window.clearTimeout(saveAnimationTimeoutRef.current)
    }

    setSaveAnimationKey((key) => key + 1)
    setIsSaveAnimating(true)

    if (onSave) {
      try {
        await onSave()
      } finally {
        finishSaveAnimation()
      }
    } else {
      finishSaveAnimation()
    }
  }

  return (
    <div
      className="surface-ink flex flex-shrink-0 items-center gap-2.5 px-3"
      style={{ height: EDITOR_LAYOUT_CSS_VALUES.toolbarHeight }}
      role="toolbar"
      aria-label={t('toolbar.ariaLabel')}
    >
      <div className="flex items-center gap-2.5">
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          onClick={handleBackClick}
          data-tooltip={t('toolbar.backToProjects')}
          data-tooltip-side="right"
          aria-label={t('toolbar.backToProjectsAria')}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>

        <UnsavedChangesDialog
          open={showUnsavedDialog}
          onOpenChange={setShowUnsavedDialog}
          onSave={handleSave}
          projectName={project?.name}
        />

        <Separator orientation="vertical" className="h-5" />

        <div className="flex min-w-0 flex-col -space-y-0.5">
          <h1
            className={cn('truncate text-sm font-medium leading-none', concise && 'max-w-[140px]')}
            title={project?.name}
          >
            {project?.name || t('common.untitledProject')}
          </h1>
          {!concise && <ProjectSpecs project={project} summary={projectSummary} />}
        </div>

        <FormatChip compact={concise} />
        <CutSwitcher
          projectId={projectId}
          canvas={{ width: project.width, height: project.height }}
          compact={concise}
          onSave={handleSave}
        />
        <AgentProjectSwitcher
          projectId={projectId}
          projectName={project?.name || t('common.untitledProject')}
          compact={concise}
          onSave={handleSave}
        />
      </div>

      <div className="flex flex-1 items-center justify-center gap-3">
        {!concise && <WorkspaceSwitcher />}
        <ViewModeSwitch concise={concise} />
      </div>

      <LocalInferenceStatusPill />

      <ShortcutsDialog open={showShortcutsDialog} onOpenChange={setShowShortcutsDialog} />

      <SettingsDialog open={showSettingsDialog} onOpenChange={setShowSettingsDialog} />

      <WhatsNewDialog open={showWhatsNewDialog} onOpenChange={setShowWhatsNewDialog} />

      <div className="flex items-center gap-1.5">
        {!concise && import.meta.env.DEV && import.meta.env.VITE_SHOW_DEBUG_PANEL !== 'false' && (
          <DebugPopover projectId={projectId} />
        )}

        {concise ? (
          <ConciseSettingsMenu
            hasUnseenWhatsNew={hasUnseenWhatsNew}
            onOpenWhatsNew={openWhatsNew}
            onOpenSettings={() => setShowSettingsDialog(true)}
            onOpenShortcuts={() => setShowShortcutsDialog(true)}
          />
        ) : (
          <UtilityButtons
            hasUnseenWhatsNew={hasUnseenWhatsNew}
            onOpenWhatsNew={openWhatsNew}
            onOpenSettings={() => setShowSettingsDialog(true)}
            onOpenShortcuts={() => setShowShortcutsDialog(true)}
          />
        )}

        <Separator orientation="vertical" className="h-5" />

        {/* Actions */}
        <SaveButton
          concise={concise}
          isSaveAnimating={isSaveAnimating}
          saveAnimationKey={saveAnimationKey}
          onSave={handleSave}
        />

        {onOpenRenderQueue && (
          <Button
            variant="outline"
            size="icon"
            className="h-7 w-7 relative"
            onClick={onOpenRenderQueue}
            data-tooltip={t('toolbar.renderQueue')}
            data-tooltip-side="bottom"
            aria-label={t('toolbar.renderQueueAria')}
          >
            <ListVideo className="h-4 w-4" />
            {renderQueueCount > 0 && (
              <span className="absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium leading-none text-primary-foreground">
                {renderQueueCount}
              </span>
            )}
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" className="gap-1.5 px-4">
              <Download className="h-4 w-4" />
              {t('toolbar.export')}
              <ChevronDown className="h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onExport} className="gap-2">
              <Video className="h-4 w-4" />
              {t('toolbar.exportVideo')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onExportBundle} className="gap-2">
              <FolderArchive className="h-4 w-4" />
              {t('toolbar.downloadProjectZip')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
})

function SaveAnimationIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      version="1.1"
      id="L6"
      xmlns="http://www.w3.org/2000/svg"
      x="0px"
      y="0px"
      viewBox="12 12 76 76"
      enableBackground="new 12 12 76 76"
      xmlSpace="preserve"
      aria-hidden="true"
    >
      <rect fill="none" stroke="currentColor" strokeWidth="4" x="25" y="25" width="50" height="50">
        <animateTransform
          attributeName="transform"
          dur="0.5s"
          from="0 50 50"
          to="180 50 50"
          type="rotate"
          id="strokeBox"
          attributeType="XML"
          begin="rectBox.end"
        />
      </rect>
      <rect x="27" y="27" fill="currentColor" width="46" height="50">
        <animate
          attributeName="height"
          dur="1.3s"
          attributeType="XML"
          from="50"
          to="0"
          id="rectBox"
          fill="freeze"
          begin="0s;strokeBox.end"
        />
      </rect>
    </svg>
  )
}

function DebugPopover({ projectId }: { projectId: string }) {
  const { t } = useTranslation()
  const debugPanelOpen = useDebugStore((s) => s.debugPanelOpen)
  const setDebugPanelOpen = useDebugStore((s) => s.setDebugPanelOpen)

  return (
    <Popover open={debugPanelOpen} onOpenChange={setDebugPanelOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className={cn(
            'h-7 w-7',
            debugPanelOpen && 'bg-amber-500/15 border-amber-500/50 text-amber-700',
          )}
          data-tooltip={debugPanelOpen ? undefined : t('toolbar.debugPanel')}
          data-tooltip-side="bottom"
          aria-label={t('toolbar.debugPanelAria')}
        >
          <Bug className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-64 p-0 bg-popover border-border text-popover-foreground"
      >
        <ProjectDebugPanel projectId={projectId} />
      </PopoverContent>
    </Popover>
  )
}
