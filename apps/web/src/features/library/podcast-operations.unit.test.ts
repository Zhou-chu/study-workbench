import { describe, expect, it } from 'vitest';
import { validatePodcastContext } from './podcast-operations';
import { emptyPodcastForm, isPodcastInput } from './podcast-state';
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
