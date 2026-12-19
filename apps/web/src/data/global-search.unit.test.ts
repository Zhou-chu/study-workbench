import { describe, expect, it } from 'vitest';
import { hasGlobalSearchTarget, parseSearch, rankSearchResults, resultScore, validScope } from './global-search';

describe('workspace search response', () => {
    it('retains both source and note rows and the total beyond the current page', () => {
        const results = [{ id: 'source-1', title: 'Lecture notes', relevance: 0 }, { id: 'note-2', snippet: 'Energy storage', similarity: 0.7 }];
        expect(parseSearch({ results, total_count: 12, search_type: 'vector', request_id: 'fixture-only' }))
            .toEqual({ results, total_count: 12, search_type: 'vector' });
        expect(results.map(resultScore)).toEqual([0, 0.7]);
    });

    it('keeps empty results distinct from an invalid response', () => {
        const empty = { results: [], total_count: 0, search_type: 'text' };
        expect(parseSearch(empty)).toEqual(empty);
    });

    it.each([
        null,
        { results: null, total_count: 0, search_type: 'text' },
        { results: [{ id: 'source' }, null], total_count: 2, search_type: 'text' },
        { results: [], total_count: '0', search_type: 'text' },
        { results: [], total_count: 1.5, search_type: 'text' },
        { results: [], total_count: -1, search_type: 'text' },
        { results: [], total_count: 0 },
    ])('does not turn incomplete search data into successful zero results: %j', value => {
        expect(() => parseSearch(value)).toThrow('Invalid search response');
    });

    it('uses the first finite score, preserving zero and excluding unavailable scores', () => {
        expect(resultScore({ relevance: 0, similarity: 0.8, score: 0.9 })).toBe(0);
        expect(resultScore({ relevance: NaN, similarity: 0.7, score: 0.9 })).toBe(0.7);
        expect(resultScore({ relevance: Infinity, similarity: '0.7', score: 0.4 })).toBe(0.4);
        expect(resultScore({ similarity: null })).toBeNull();
    });
});

describe('workspace search notebook scope', () => {
    it('allows a workspace-wide search or up to 50 explicitly selected notebooks', () => {
        const scope = Array.from({ length: 50 }, (_, index) => `notebook-${index}`);
        expect(validScope([])).toBe(true);
        expect(validScope(scope)).toBe(true);
        expect(validScope([...scope, 'notebook-extra'])).toBe(false);
    });

    it.each(['', ' ', 'problem set', 'notes\n'])('rejects an incomplete notebook key: %j', key => {
        expect(validScope(['valid-notebook', key])).toBe(false);
    });
});


it('keeps finite scores ahead of unavailable ones without mutating response order', () => {
    const rows = Object.freeze([
        { id: 'missing' }, { id: 'low', score: -0.7 }, { id: 'zero', relevance: 0 },
        { id: 'higher', similarity: 0.7 }, { id: 'also-zero', score: 0 }, { id: 'nonfinite', score: Infinity },
    ]);
    expect(rankSearchResults(rows).map(({ row, index, score }) => [row.id, index, score])).toEqual([
        ['higher', 3, 0.7], ['zero', 2, 0], ['also-zero', 4, 0], ['low', 1, -0.7],
        ['missing', 0, null], ['nonfinite', 5, null],
    ]);
    expect(rows[0]?.id).toBe('missing');
    expect(rankSearchResults([])).toEqual([]);
});

it.each([
    { mode: 'search', includeSources: false, includeNotes: false, allowed: false },
    { mode: 'search', includeSources: true, includeNotes: false, allowed: true },
    { mode: 'search', includeSources: false, includeNotes: true, allowed: true },
    { mode: 'search', includeSources: true, includeNotes: true, allowed: true },
    { mode: 'ask', includeSources: false, includeNotes: false, allowed: true },
] as const)('checks target selection only in search mode: %j', ({ allowed, ...query }) => {
    expect(hasGlobalSearchTarget(query)).toBe(allowed);
});
