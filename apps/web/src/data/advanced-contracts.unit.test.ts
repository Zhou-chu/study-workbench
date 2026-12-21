import { describe, expect, it } from 'vitest';
import { commandId, parseApiVersion, parseRebuildReceipt, parseRebuildStatus, rebuildUnknown, validRebuildRequest } from './advanced-contracts';

const id = 'command:reindex';
const state = { command_id: id, status: 'running' };
const options = { mode: 'existing', include_sources: true, include_notes: false, include_insights: false } as const;
const unknown = { code: 'COMMAND_SUBMISSION_UNKNOWN', retry_safe: false };

describe('index rebuild contracts independent of settings UI', () => {
    it('accepts both modes with at least one selected index and rejects an empty selection', () => {
        expect(validRebuildRequest(options)).toBe(true);
        expect(validRebuildRequest({ ...options, mode: 'all', include_sources: false, include_notes: true })).toBe(true);
        expect(validRebuildRequest({ ...options, include_sources: false })).toBe(false);
    });

    it('keeps the command ID and an estimate of zero without inventing a completed job', () => {
        expect(commandId(id)).toBe(id);
        expect(parseRebuildReceipt({ command_id: id, total_items: 0, message: 'Queued' })).toEqual({ command_id: id, total_items: 0 });
        expect(() => parseRebuildReceipt({ command_id: id, total_items: 1.5, message: 'Queued' })).toThrow('Invalid advanced count');
        expect(() => parseRebuildReceipt({ command_id: id, estimated_items: 4, message: 'Queued' })).toThrow('Invalid advanced count');
    });

    it('keeps zero counters, fractional progress and unavailable completion time', () => {
        const input = {
            ...state,
            progress: { processed: 1, total: 3, percentage: 33.33 },
            stats: { sources: 1, notes: 0, failed: 0 },
            started_at: '2026-12-12T16:00:00Z',
            completed_at: null,
            error_message: '',
        };
        expect(parseRebuildStatus(input, id)).toEqual({
            ...state, progress: input.progress, stats: input.stats,
            started_at: input.started_at, completed_at: null, error_present: false,
        });
        expect(parseRebuildStatus({ ...state, error_message: null }, id)).toEqual({ ...state, error_present: false });
        expect(parseRebuildStatus(state, id)).toEqual(state);
    });

    it.each([
        { progress: { processed: 1, total: 3, percentage: 101 } },
        { progress: { processed: 1, total: 3, percentage: -1 } },
        { progress: { processed: -1, total: 3, percentage: 0 } },
        { stats: { notes: 1.5 } },
        { completed_at: 'not a date' },
        { status: '' },
    ])('does not turn malformed status into a successful observation: %j', patch => {
        expect(() => parseRebuildStatus({ ...state, ...patch }, id)).toThrow();
    });

    it('keeps explicit no-update and distinguishes omitted metadata', () => {
        expect(parseApiVersion({ version: '1.0.0', latestVersion: null, hasUpdate: false }))
            .toEqual({ version: '1.0.0', latestVersion: null, hasUpdate: false });
        expect(parseApiVersion({ version: '1.0.1', latestVersion: '1.1.0', hasUpdate: true }))
            .toEqual({ version: '1.0.1', latestVersion: '1.1.0', hasUpdate: true });
        expect(parseApiVersion({ version: '1.0.1' })).toEqual({ version: '1.0.1' });
        expect(() => parseApiVersion({ version: '1.0.1', hasUpdate: 'false' })).toThrow('Invalid update flag');
        expect(() => parseApiVersion({ version: '1.0.1', latestVersion: '  ' })).toThrow('Invalid latest version');
    });

    it('recognizes a typed uncertain acknowledgement across response chunks', async () => {
        const text = JSON.stringify({ detail: { ...unknown, command_id: id, message: 'Request may have been queued' } });
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                const encoder = new TextEncoder();
                controller.enqueue(encoder.encode(text.slice(0, 25)));
                controller.enqueue(encoder.encode(text.slice(25)));
                controller.close();
            },
        });
        await expect(rebuildUnknown(new Response(stream, { status: 409 }))).resolves.toEqual({ command_id: id });
    });

    it('distinguishes an uncertain acknowledgement without a usable ID from an unrelated error', async () => {
        await expect(rebuildUnknown(Response.json({ detail: unknown }, { status: 409 }))).resolves.toEqual({});
        await expect(rebuildUnknown(Response.json({ detail: { ...unknown, command_id: '' } }, { status: 409 }))).resolves.toEqual({});
        await expect(rebuildUnknown(Response.json({ detail: { ...unknown, retry_safe: true } }, { status: 409 }))).resolves.toBeNull();
        await expect(rebuildUnknown(Response.json({ detail: unknown }, { status: 503 }))).resolves.toBeNull();
        await expect(rebuildUnknown(new Response(null, { status: 409 }))).resolves.toBeNull();
        await expect(rebuildUnknown(new Response('not JSON', { status: 409 }))).resolves.toBeNull();
    });

    it('cancels reading when an oversized backend message exceeds the acknowledgement budget', async () => {
        let cancelled = false;
        const stream = new ReadableStream<Uint8Array>({
            start(controller) { controller.enqueue(new Uint8Array(8193)); },
            cancel() { cancelled = true; },
        });
        await expect(rebuildUnknown(new Response(stream, { status: 409 }))).resolves.toBeNull();
        expect(cancelled).toBe(true);
    });
});
