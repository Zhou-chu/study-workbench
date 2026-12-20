import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { sourcesApi } from '@/lib/api/sources'
import { SourceCard } from './SourceCard'

vi.mock('@/lib/api/sources', () => ({ sourcesApi: { status: vi.fn() } }))

it('keeps an uncertain source readable and checks status without resubmitting', async () => {
  const status = vi.mocked(sourcesApi.status).mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({
    status: 'completed', message: 'Done', command_id: 'command:confirmed',
  })
  const onRetry = vi.fn()
  const onClick = vi.fn()
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <SourceCard source={{
        id: 'source:notes', title: 'Saved notes', asset: { url: 'https://example.com' },
        embedded: false, embedded_chunks: 0, insights_count: 0, created: '', updated: '',
        status: 'unknown', processing_info: { submission_unknown: true },
      }} onRetry={onRetry} onClick={onClick} />
    </QueryClientProvider>,
  )

  expect(screen.getByText('workbench.sourceProcessingUnknown')).toBeVisible()
  expect(screen.getByText('workbench.sourceSubmissionUnresolved')).toBeVisible()
  expect(screen.queryByText('sources.retryProcessing')).not.toBeInTheDocument()
  expect(status).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Saved notes'))
  expect(onClick).toHaveBeenCalledExactlyOnceWith('source:notes')
  fireEvent.click(screen.getByRole('button', { name: 'workbench.checkSourceStatus' }))

  expect(await screen.findByRole('status')).toHaveTextContent('common.error')
  expect(screen.getByText('workbench.sourceProcessingUnknown')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'workbench.checkSourceStatus' }))
  await vi.waitFor(() => expect(screen.queryByText('workbench.sourceProcessingUnknown')).not.toBeInTheDocument())
  expect(status.mock.calls).toEqual([['source:notes'], ['source:notes']])
  expect(onRetry).not.toHaveBeenCalled()
  expect(onClick).toHaveBeenCalledTimes(1)
})
