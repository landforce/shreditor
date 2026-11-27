import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useEditorStore } from '@/shared/state/editor'
import { cn } from '@/shared/ui/cn'
import { MediaLibrary, useMediaLibraryStore } from '@/features/editor/deps/media-library'

const FOCUS_EVENT = 'shreditor:focus-media-bin'
const FLASH_MS = 1200

/**
 * The concise layout's media bin, under the context card beside the preview:
 * the full media library (its own toolbar carries import and search).
 */
export const ConciseMediaBin = memo(function ConciseMediaBin() {
  const { t } = useTranslation()
  const setActiveTab = useEditorStore((s) => s.setActiveTab)
  const setLeftSidebarOpen = useEditorStore((s) => s.setLeftSidebarOpen)
  const importMedia = useMediaLibraryStore((s) => s.importMedia)
  const rootRef = useRef<HTMLDivElement>(null)
  const flashTimer = useRef<number | undefined>(undefined)
  const [flash, setFlash] = useState(false)

  useEffect(() => {
    const handleFocus = () => {
      rootRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      setFlash(true)
      window.clearTimeout(flashTimer.current)
      flashTimer.current = window.setTimeout(() => setFlash(false), FLASH_MS)
      window.setTimeout(() => rootRef.current?.querySelector<HTMLInputElement>('input')?.focus(), 0)
    }
    window.addEventListener(FOCUS_EVENT, handleFocus)
    return () => {
      window.removeEventListener(FOCUS_EVENT, handleFocus)
      window.clearTimeout(flashTimer.current)
    }
  }, [])

  const handleImport = useCallback(
    (storageMode: 'copy' | 'link') => {
      void importMedia({ storageMode }).catch(() => undefined)
    },
    [importMedia],
  )

  const openTranscript = useCallback(() => {
    setActiveTab('transcript')
    setLeftSidebarOpen(true)
  }, [setActiveTab, setLeftSidebarOpen])

  return (
    <div
      ref={rootRef}
      data-testid="concise-media-bin"
      className={cn(
        'flex h-full min-h-0 min-w-0 flex-col transition-shadow',
        flash && 'ring-2 ring-inset ring-primary',
      )}
    >
      <div className="flex h-9 flex-shrink-0 items-center gap-2 border-b border-border px-2.5">
        <span className="text-xs font-medium">{t('editor.concise.shell.mediaTitle')}</span>
        <span className="min-w-0 truncate text-[11px] text-muted-foreground">
          {t('editor.concise.shell.mediaHint')}
        </span>
        <div className="flex-1" />
        <Button
          variant="outline"
          size="sm"
          className="h-6 gap-1 px-2 text-xs"
          onClick={openTranscript}
        >
          <FileText className="h-3 w-3" />
          {t('editor.concise.shell.transcript')}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              aria-label={t('editor.concise.shell.mediaTools')}
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => handleImport('link')}>
              {t('editor.concise.shell.importLink')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <MediaLibrary />
      </div>
    </div>
  )
})
