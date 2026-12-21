'use client'

import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { NotebookResponse } from '@/lib/types/api'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { FileText, StickyNote } from 'lucide-react'
import { NotebookEntryActions } from './NotebookEntryActions'
import { formatDistanceToNow } from 'date-fns'
import { useTranslation } from '@/lib/hooks/use-translation'
import { getDateLocale } from '@/lib/utils/date-locale'
interface NotebookCardProps {
  notebook: NotebookResponse
}

export function NotebookCard({ notebook }: NotebookCardProps) {
  const { t, language } = useTranslation()
  const router = useRouter()

  const handleCardClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return
    router.push(`/notebooks/${encodeURIComponent(notebook.id)}/study`)
  }

  return (
    <Card
      className="group card-hover"
      onClick={handleCardClick}
      style={{ cursor: 'pointer' }}
    >
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between">
            <div className="flex-1 min-w-0">
              <span aria-hidden className="mb-2 block h-2 w-2 rounded-[3px] bg-teal" />
              <CardTitle className="text-base truncate">
                {notebook.name}
              </CardTitle>
              {notebook.archived && (
                <Badge variant="secondary" className="mt-1">
                  {t('notebooks.archived')}
                </Badge>
              )}
            </div>

            <NotebookEntryActions notebook={notebook} />
          </div>
        </CardHeader>

        <CardContent>
          <CardDescription className="line-clamp-2 text-sm">
            {notebook.description || t('chat.noDescription')}
          </CardDescription>

          <div className="mt-3 text-xs text-muted-foreground">
            {t('common.updated', { time: formatDistanceToNow(new Date(notebook.updated), {
              addSuffix: true,
              locale: getDateLocale(language)
            }) })}
          </div>

          <Button asChild variant="outline" size="sm" className="mt-3 max-w-full">
            <Link href={`/notebooks/${encodeURIComponent(notebook.id)}/study`} onClick={event => event.stopPropagation()}>{t('workbench.open')}</Link>
          </Button>

          {/* Item counts footer */}
          <div className="mt-3 flex items-center gap-3 border-t pt-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <FileText className="h-3 w-3" />
              <span>{notebook.source_count}</span>
            </span>
            <span className="flex items-center gap-1">
              <StickyNote className="h-3 w-3" />
              <span>{notebook.note_count}</span>
            </span>
          </div>
        </CardContent>
    </Card>

  )
}
