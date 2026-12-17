'use client'

import type { ComponentProps, ReactNode } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/hooks/use-translation'

interface ProfileFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  mode: 'create' | 'edit'
  isSubmitting: boolean
  canSubmit: boolean
  onSubmit: ComponentProps<'form'>['onSubmit']
  notice?: ReactNode
  children: ReactNode
}

export function ProfileFormDialog({
  open, onOpenChange, title, description, mode, isSubmitting, canSubmit, onSubmit, notice, children,
}: ProfileFormDialogProps) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {notice}
        <form onSubmit={onSubmit} className="space-y-6 pt-2">
          {children}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={isSubmitting || !canSubmit}>
              {isSubmitting ? t('common.saving') : mode === 'edit' ? t('common.saveChanges') : t('podcasts.createProfile')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
