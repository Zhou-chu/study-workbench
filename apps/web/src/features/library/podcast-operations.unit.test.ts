import { describe, expect, it, vi } from 'vitest';
import { publishTurnTarget, RequestNotDispatchedError, sessionCoordinator } from '@study/web-transport';
import { LibraryError, type LibraryApi } from '../../data/library-api';
import { sourceContext } from '../../test/source-fixtures';
import type { LibraryDraft, LibraryStore } from './library-store';
import { executePodcast, podcastOperationFor, validatePodcastContext } from './podcast-operations';
import { emptyPodcastForm, isPodcastInput, type PodcastOperation } from './podcast-state';
import type { ContextConfig } from '../../data/native-chat';

const config: ContextConfig = {
    sources: { lecture: 'full content', summary: 'insights', excluded: 'not in' },
    notes: { note: 'full content', excludedNote: 'not in' },
};
const membership = { sources: ['lecture', 'summary', 'excluded'], notes: ['note', 'excludedNote'] };
const lecture = { id: 'lecture', title: 'Lecture', full_text: 'An introduction to signals' };
const summary = { id: 'summary', insights: [{ content: 'Main concepts', insight_type: 'summary' }] };
const note = { id: 'note', title: 'Revision', content: 'Study questions' };
const preview = (sources: unknown[], notes: unknown[]) => ({
    context: { sources, notes }, token_count: 20, char_count: 80,
});

describe('podcast context preparation', () => {
    it('accepts usable source text, insights, and selected notes', () => {
        expect(validatePodcastContext(config, membership, preview([lecture, summary], [note]))).toEqual([]);
    });
    it('reports a selected item missing from the preview', () => {
        expect(validatePodcastContext(config, membership, preview([lecture], [note]))).toEqual([
            { id: 'summary', kind: 'missing' },
        ]);
    });
    it('reports an empty preview for each selected item without including unselected items', () => {
        expect(validatePodcastContext(config, membership, preview([], []))).toEqual([
            { id: 'lecture', kind: 'missing' }, { id: 'summary', kind: 'missing' }, { id: 'note', kind: 'missing' },
        ]);
    });
    it('reports selected content which has not been extracted yet', () => {
        expect(validatePodcastContext(config, membership, preview(
            [{ ...lecture, full_text: '  ' }, { ...summary, insights: [] }], [{ ...note, content: '' }],
        ))).toEqual([
            { id: 'lecture', kind: 'unusable' }, { id: 'summary', kind: 'unusable' }, { id: 'note', kind: 'unusable' },
        ]);
    });
    it('supports a notebook with no selected sources or notes', () => {
        expect(validatePodcastContext({ sources: {}, notes: {} }, membership, preview([], []))).toEqual([]);
    });
});

it('starts each podcast draft with independent empty fields and identity', () => {
    const a = emptyPodcastForm(), b = emptyPodcastForm();
    expect(a).toMatchObject({ kind: 'podcast-form', formKey: 'generate', name: '', instructions: '', profileId: '', selectionVersion: 0, selection: {} });
    expect(a.intentId).not.toBe(b.intentId);
    expect(a.selection).not.toBe(b.selection);
    expect(['podcast-form', 'podcast-profile-form', 'podcast-operation', 'search'].map(kind => isPodcastInput({ kind }))).toEqual([true, true, true, false]);
});

const operation = (action: PodcastOperation['action'], targetId: string | null, request?: PodcastOperation['request']): PodcastOperation => ({
    kind: 'podcast-operation', key: 'revision-audio', action, targetId, originId: 'revision-form', ...(request === undefined ? {} : { request }),
});
function dispatch(input: PodcastOperation) {
    const c = sourceContext(), g = sessionCoordinator.current(), id = 'draft:podcast', key = id + ':2';
    const token = { id, attempt: 2, revision: 0, context: c, generation: g };
    const row: LibraryDraft = { id, input, owner: { kind: 'podcast', key: input.key }, context: c, generation: g,
        revision: 0, token, status: 'pending', attempt: 2, retired: false, dirty: true, receipts: [], stopRequested: false };
    const store = {
        getSnapshot: vi.fn<LibraryStore['getSnapshot']>(() => []),
        open: vi.fn<LibraryStore['open']>(() => id),
        begin: vi.fn<LibraryStore['begin']>(() => row),
        item: vi.fn<LibraryStore['item']>(),
        finish: vi.fn<LibraryStore['finish']>(),
        podcastProfile: vi.fn<LibraryStore['podcastProfile']>(),
    };
    const profiles = () => ({ create: vi.fn(), update: vi.fn(), duplicate: vi.fn(), delete: vi.fn() });
    const api = {
        podcasts: { generate: vi.fn(), retry: vi.fn(), delete: vi.fn() },
        episodeProfiles: profiles(),
        speakerProfiles: profiles(),
    };
    return { c, g, id, key, token, row, store, api, run: () => executePodcast(store as unknown as LibraryStore, input, api as unknown as LibraryApi) };
}
const generation = { episode_profile: 'episode-profile', speaker_profile: 'speaker-profile', episode_name: 'Revision', content: 'Lecture notes' };

it('does not dispatch when the session is unavailable, or duplicate an in-flight podcast action', async () => {
    const f = dispatch(operation('generate', null, generation));
    publishTurnTarget(f.c.target, false);
    expect(await f.run()).toBeNull();
    expect(f.store.open).not.toHaveBeenCalled();
    sourceContext();
    f.store.getSnapshot.mockReturnValue([{ ...f.row, id: 'prior' }]);
    expect(await f.run()).toBe('prior');
    expect(f.store.open).not.toHaveBeenCalled();
    expect(f.api.podcasts.generate).not.toHaveBeenCalled();
    expect(podcastOperationFor([f.row, { ...f.row, id: 'latest' }], 'revision-form')?.id).toBe('latest');
});

it('stores an accepted command for generation and retry, not a completed episode', async () => {
    const f = dispatch(operation('generate', null, generation));
    f.api.podcasts.generate.mockResolvedValue({ job_id: 'command:make' });
    expect(await f.run()).toBe(f.id);
    expect(f.api.podcasts.generate).toHaveBeenCalledExactlyOnceWith(generation, f.c, f.key);
    expect(f.store.item).toHaveBeenCalledExactlyOnceWith(f.id, f.token, 0, { state: 'accepted', commandId: 'command:make' }, f.c, f.g);
    expect(f.store.finish).toHaveBeenCalledExactlyOnceWith(f.id, f.token, 'accepted', f.c, f.g, 'command:make');
    const r = dispatch(operation('retry', 'episode:old'));
    r.api.podcasts.retry.mockResolvedValue({ job_id: 'command:retry' });
    await r.run();
    expect(r.api.podcasts.retry).toHaveBeenCalledExactlyOnceWith('episode:old', r.c, r.key);
    expect(r.store.item).toHaveBeenCalledExactlyOnceWith(r.id, r.token, 0, { state: 'accepted', commandId: 'command:retry', targetId: 'episode:old' }, r.c, r.g);
});

const episodeInput = { name: 'Episode outline', default_briefing: 'Brief', speaker_config: 'speaker-profile' };
const speakerInput = { name: 'Host', speakers: [{ name: 'Host' }] };
it.each([
    ['save-episode', 'episodeProfiles', episodeInput],
    ['save-speaker', 'speakerProfiles', speakerInput],
] as const)('routes %s to the expected create or update and stores the returned profile', async (action, table, request) => {
    for (const target of [null, 'profile:previous']) {
        const f = dispatch(operation(action, target, request));
        const response = { ...request, id: 'profile:saved' };
        const mode = target ? 'update' : 'create';
        f.api[table][mode].mockResolvedValue(response);
        await f.run();
        expect(f.api[table][mode]).toHaveBeenCalledExactlyOnceWith(...(target ? [target] : []), request, f.c, f.key);
        expect(f.store.podcastProfile).toHaveBeenCalledExactlyOnceWith(f.id, f.token, response);
        expect(f.store.finish).toHaveBeenCalledExactlyOnceWith(f.id, f.token, 'succeeded', f.c, f.g, undefined);
    }
});

it.each([
    ['delete-episode', 'podcasts', 'delete'],
    ['delete-episode-profile', 'episodeProfiles', 'delete'],
    ['delete-speaker-profile', 'speakerProfiles', 'delete'],
    ['duplicate-episode', 'episodeProfiles', 'duplicate'],
    ['duplicate-speaker', 'speakerProfiles', 'duplicate'],
] as const)('preserves the operation target and receipt when dispatching %s', async (action, table, mode) => {
    const f = dispatch(operation(action, 'resource:old'));
    const resourceId = mode === 'duplicate' ? 'resource:copy' : 'resource:old';
    const call = mode === 'delete' ? f.api[table].delete : f.api[table].duplicate;
    if (mode === 'duplicate') call.mockResolvedValue({ id: resourceId });
    await f.run();
    expect(call).toHaveBeenCalledExactlyOnceWith('resource:old', f.c, f.key);
    expect(f.store.item).toHaveBeenCalledExactlyOnceWith(f.id, f.token, 0, { state: 'accepted', targetId: 'resource:old', resourceId }, f.c, f.g);
});

it.each([
    [new RequestNotDispatchedError('aborted'), 'not-sent', {}],
    [new LibraryError('rejected', 422), 'rejected', {}],
    [new LibraryError('unknown', 503, 'episode:sample', 'command:sample'), 'unknown', { resourceId: 'episode:sample', commandId: 'command:sample' }],
] as const)('distinguishes dispatch failure from a rejected or unresolved podcast request (%s)', async (error, state, receipt) => {
    const f = dispatch(operation('retry', 'episode:old'));
    f.api.podcasts.retry.mockRejectedValue(error);
    await f.run();
    expect(f.store.item).toHaveBeenCalledExactlyOnceWith(f.id, f.token, 0, { state, targetId: 'episode:old', ...receipt }, f.c, f.g);
    expect(f.store.finish).toHaveBeenCalledExactlyOnceWith(f.id, f.token, state, f.c, f.g);
});

it('rejects duplicate selected rows and reports removed membership without making a request', () => {
    const changed = { sources: ['lecture'], notes: ['note'] };
    expect(validatePodcastContext(config, changed, preview([lecture, lecture, summary], [note]))).toEqual([
        { id: 'lecture', kind: 'invalid' }, { id: 'summary', kind: 'invalid' },
    ]);
});
