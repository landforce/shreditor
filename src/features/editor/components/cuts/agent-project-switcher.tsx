import { memo, useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Clapperboard } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { AgentProject } from '@/infrastructure/storage'
import { useAgentProjectsStore, useAgentProjectsSync } from '@/shared/state/agent-projects'
import { useTimelineStore } from '@/features/editor/deps/timeline-store'
import { UnsavedChangesDialog } from '../unsaved-changes-dialog'

const NONE: AgentProject[] = []

/** "Follow agent publishes": one setting for cuts and projects. */
export function FollowAgentToggle() {
  const { t } = useTranslation()
  const enabled = useAgentProjectsStore((s) => s.followEnabled)
  return (
    <DropdownMenuCheckboxItem
      checked={enabled}
      onCheckedChange={(checked) =>
        useAgentProjectsStore.getState().setFollowEnabled(checked === true)
      }
      onSelect={(event) => event.preventDefault()}
      data-testid="follow-agent-toggle"
    >
      {t('cuts.agentProjects.follow')}
    </DropdownMenuCheckboxItem>
  )
}

interface AgentProjectSwitcherProps {
  projectId: string
  projectName: string
  compact?: boolean
  onSave?: () => Promise<void>
}

/**
 * The agent's other videos (docs/cuts.md, Several videos): every project the
 * agent worked on in the last day, one per cut group, with "working" and
 * "new pass" marks. Hidden until there is another one. With following on,
 * a pass the agent publishes into one of them opens it (asking first when
 * there are unsaved edits).
 */
export const AgentProjectSwitcher = memo(function AgentProjectSwitcher({
  projectId,
  projectName,
  compact = false,
  onSave,
}: AgentProjectSwitcherProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  useAgentProjectsSync(projectId)
  const others = useAgentProjectsStore((s) => (s.projectId === projectId ? s.others : NONE))
  const fresh = useAgentProjectsStore((s) => s.fresh)
  const follow = useAgentProjectsStore((s) => s.follow)
  const [pending, setPending] = useState<string | null>(null)

  const go = (id: string) => navigate({ to: '/editor/$projectId', params: { projectId: id } })
  const switchTo = (id: string) => {
    if (id === projectId) return
    if (useTimelineStore.getState().isDirty) setPending(id)
    else void go(id)
  }

  useEffect(() => {
    if (!follow) return
    useAgentProjectsStore.setState({ follow: null })
    const name = useAgentProjectsStore
      .getState()
      .others.find((entry) => entry.id === follow.projectId)?.name
    toast.info(t('cuts.agentProjects.followed', { name: name ?? '' }))
    switchTo(follow.projectId)
    // switchTo is rebuilt every render; only a new publish matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow])

  if (others.length === 0) return null
  const pendingEntry = others.find((entry) => entry.id === pending)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="agent-project-switcher"
            aria-label={t('cuts.agentProjects.open', { count: others.length + 1 })}
            className="relative flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-2.5 text-xs font-semibold transition-colors hover:bg-muted"
          >
            <Clapperboard
              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            {!compact && <span>{t('cuts.agentProjects.label')}</span>}
            <span className="font-medium text-muted-foreground">{others.length + 1}</span>
            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
            {fresh.length > 0 && (
              <span
                className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-primary"
                aria-label={t('cuts.agentProjects.freshAria')}
                data-testid="agent-project-fresh"
              />
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <DropdownMenuLabel className="text-[11px] text-muted-foreground">
            {t('cuts.agentProjects.title')}
          </DropdownMenuLabel>
          <DropdownMenuItem className="gap-2" disabled>
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{projectName}</span>
          </DropdownMenuItem>
          {others.map((entry) => (
            <DropdownMenuItem
              key={entry.id}
              className="gap-2"
              data-testid="agent-project-option"
              onSelect={() => switchTo(entry.id)}
              title={entry.label ?? undefined}
            >
              <Check className="h-3.5 w-3.5 shrink-0 opacity-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {entry.working ? (
                <span className="flex items-center gap-1 text-[10px] font-semibold text-muted-foreground">
                  <span
                    className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500"
                    aria-hidden="true"
                  />
                  {t('cuts.agentProjects.working')}
                </span>
              ) : (
                fresh.includes(entry.id) && (
                  <span className="rounded-full bg-primary-soft px-1.5 text-[10px] font-semibold text-primary-text">
                    {t('cuts.switcher.newPass')}
                  </span>
                )
              )}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <FollowAgentToggle />
        </DropdownMenuContent>
      </DropdownMenu>
      {onSave && (
        <UnsavedChangesDialog
          open={pending !== null}
          onOpenChange={(open) => !open && setPending(null)}
          onSave={onSave}
          projectName={projectName}
          onLeave={() => {
            if (pendingEntry) void go(pendingEntry.id)
            setPending(null)
          }}
        />
      )}
    </>
  )
})
