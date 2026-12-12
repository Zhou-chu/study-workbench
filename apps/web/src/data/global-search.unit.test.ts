import { describe, expect, it } from 'vitest';
import { parseSearch, resultScore, validScope } from './global-search';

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
