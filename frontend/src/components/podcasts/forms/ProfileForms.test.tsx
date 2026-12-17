import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { EpisodeProfileFormDialog } from './EpisodeProfileFormDialog'
import { SpeakerProfileFormDialog } from './SpeakerProfileFormDialog'

const { mutateAsync } = vi.hoisted(() => ({ mutateAsync: vi.fn() }))
vi.mock('@/lib/hooks/use-podcasts', () => {
  const mutation = () => ({ mutateAsync, isPending: false })
  return {
    useCreateEpisodeProfile: mutation,
    useUpdateEpisodeProfile: mutation,
    useCreateSpeakerProfile: mutation,
    useUpdateSpeakerProfile: mutation,
    useLanguages: () => ({ data: [] }),
  }
})
vi.mock('@/components/common/ModelSelector', () => ({ ModelSelector: () => null }))

for (const kind of ['episode', 'speaker'] as const) {
  it(`does not offer to save a missing ${kind} edit target but allows cancellation`, () => {
    const onOpenChange = vi.fn()
    const props = { mode: 'edit', open: true, onOpenChange } as const
    render(kind === 'episode'
      ? <EpisodeProfileFormDialog {...props} speakerProfiles={[{ id: 'speaker_profile:1', name: 'Default', description: '', speakers: [] }]} />
      : <SpeakerProfileFormDialog {...props} />)
    expect(screen.getByRole('button', { name: 'common.saveChanges' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
    expect(mutateAsync).not.toHaveBeenCalled()
  })
}

it('saves an existing speaker profile through the shared edit form', async () => {
  mutateAsync.mockResolvedValue(undefined)
  const onOpenChange = vi.fn()
  render(<SpeakerProfileFormDialog mode="edit" open onOpenChange={onOpenChange} initialData={{
    id: 'speaker_profile:1', name: 'Host setup', description: '', voice_model: 'model:tts',
    speakers: [{ name: 'Host', voice_id: 'voice-1', backstory: 'Presenter', personality: 'Calm' }],
  }} />)
  fireEvent.click(screen.getByRole('button', { name: 'common.saveChanges' }))
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false))
  expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ profileId: 'speaker_profile:1' }))
})

it('keeps episode creation disabled when no speaker profile is available', () => {
  render(<EpisodeProfileFormDialog mode="create" open onOpenChange={vi.fn()} speakerProfiles={[]} />)
  expect(screen.getByText('podcasts.noSpeakerProfilesAvailable')).toBeVisible()
  expect(screen.getByRole('button', { name: 'podcasts.createProfile' })).toBeDisabled()
})
