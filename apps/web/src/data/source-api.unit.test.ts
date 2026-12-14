import { beforeEach, expect, it } from 'vitest';
import { readTurnContext, type RequestSpec, type WebTransport } from '@study/web-transport';
import { createSourceApi } from './source-api';
import { json } from '../test/notebook-fixtures';
import { sourceContext, sourceWorkspace, selection, receipt } from '../test/source-fixtures';
beforeEach(sourceContext);
function harness(reply: (r: RequestSpec) => Response | Promise<Response>) { const requests: RequestSpec[] = []; const transport: WebTransport = { send: async (r) => { requests.push(r); return reply(r); } }; return { api: createSourceApi(transport), requests }; }

it('uploads exact multipart through guarded transport, with opaque notebook/source identity and no manual headers', async () => { const { api, requests } = harness(() => json(receipt)); const file = new File(['synthetic'], 'a.txt', { type: 'text/plain' }); expect(await api.upload({ notebookId: 'n/%2F', file, idempotencyKey: 'original-key', sourceId: 's/%2F' }, readTurnContext()!)).toEqual(receipt); const req = requests[0]!; expect([req.method, req.path]).toEqual(['POST', '/personal/notebooks/n%2F%252F/sources/upload']); const form = req.body as FormData; expect([...form.keys()]).toEqual(['file', 'title', 'idempotency_key', 'source_id']); expect(form.get('file')).toBe(file); expect(form.get('idempotency_key')).toBe('original-key'); expect(form.get('source_id')).toBe('s/%2F'); expect(req).not.toHaveProperty('headers'); });

it('selection preserves reading and both scope lists, while recovery reads only workspace-view', async () => { const { api, requests } = harness(r => json(r.method === 'PATCH' ? selection : sourceWorkspace())); await api.saveSelection('n', selection, readTurnContext()!); await api.workspace('n', readTurnContext()!); expect(requests.map(r => [r.method, r.path])).toEqual([['PATCH', '/personal/notebooks/n/selection'], ['GET', '/personal/notebooks/n/workspace-view']]); expect(JSON.parse(requests[0]!.body as string)).toEqual(selection); });

it('discovery and remote writes keep exact existing wire fields and captured targets', async () => { const h = harness(r => json(r.path.endsWith('/web-import') ? { state: 'queued', ...receipt, url: 'https://example.invalid/x', warning: null } : { job_id: 'job', state: 'queued' })); const c = readTurnContext()!; await h.api.importWeb('n', { id: 'r', url: 'https://example.invalid/x', title: 'Title', snippet: 'Snippet', domain: 'example.invalid' }, 'web-key', c); await h.api.remoteAction('n', { kind: 'import', remoteNotebookId: 'remote/%2F', versionIds: [], remoteIds: ['rs'], idempotencyKey: 'remote-key' }, c); expect(JSON.parse(h.requests[0]!.body as string)).toEqual({ url: 'https://example.invalid/x', title: 'Title', snippet: 'Snippet', provider: 'firecrawl', idempotency_key: 'web-key' }); expect(JSON.parse(h.requests[1]!.body as string)).toEqual({ remote_notebook_id: 'remote/%2F', remote_source_ids: ['rs'], include_text: true, idempotency_key: 'remote-key' }); });

it('projects each version in a multi-row response using the real schema without retaining raw extras', async () => {
    const rows = [
        { source_version_id: 'first', title: 'First', private_extra: 'not-for-reader' },
        { source_version_id: 'second', title: 'Second', status: 'ready', private_extra: 'also-private' },
    ];
    const { api } = harness(() => json(rows));
    const result = await api.versions('s/opaque', readTurnContext()!);
    expect(result.map(row => row.source_version_id)).toEqual(['first', 'second']);
    expect(result[1]).toMatchObject({ title: 'Second', status: 'ready' });
    expect(JSON.stringify(result)).not.toContain('private_extra');
});

it('reads discovery readiness and sends the exact query and limit', async () => {
    const ready = { state: 'ready', provider: 'firecrawl', configured: true, max_results: 10, access_mode: 'api_key' };
    const result = { id: 'result', url: 'https://example.invalid/article', title: 'Article', snippet: '', domain: 'example.invalid' };
    const found = { provider: 'firecrawl', searched_at: '2026-11-30T00:00:00Z', results: [result], total_count: 1 };
    const { api, requests } = harness(r => json(r.method === 'GET' ? ready : found));
    const c = readTurnContext()!;
    expect(await api.webStatus(c)).toEqual(ready);
    expect(await api.searchWeb('research', 3, c)).toEqual(found);
    expect(requests.map(r => r.path)).toEqual(['/personal/web-search/status', '/personal/web-search']);
    expect(JSON.parse(requests[1]!.body as string)).toEqual({ query: 'research', limit: 3 });
});

it('reports discovery configuration required without inventing access mode', async () => {
    const readiness = { state: 'configuration_required', provider: 'firecrawl', configured: false, max_results: 10, access_mode: null };
    const { api } = harness(() => json(readiness));
    expect(await api.webStatus(readTurnContext()!)).toEqual(readiness);
});

it('returns remote capabilities and preserves two-page cursor and completion', async () => {
    const capabilities = { operations: [{ name: 'list_sources', support: 'supported' }] };
    const first = { items: [{ id: 'one', title: 'First', status: 'ready' }], next_cursor: 'page-2', listing_complete: false };
    const second = { items: [{ id: 'two', title: 'Second' }], next_cursor: null, listing_complete: true };
    const { api, requests } = harness(r => json(r.path.endsWith('capabilities') ? capabilities : r.path.includes('?cursor=') ? second : first));
    const c = readTurnContext()!;
    expect(await api.remoteCapabilities(c)).toEqual(capabilities);
    expect(await api.remoteSources('remote', null, c)).toEqual(first);
    expect(await api.remoteSources('remote', first.next_cursor, c)).toEqual(second);
    expect(requests.map(r => r.path)).toEqual(['/personal/notebooklm/capabilities', '/personal/notebooklm/notebooks/remote/sources', '/personal/notebooklm/notebooks/remote/sources?cursor=page-2']);
});

it('projects evidence hits and optional page numbers with retrieval metadata', async () => {
    const retrieval = { requested_method: 'lexical', retrieval_method: 'lexical', fallback_reason: null, indexed_version_count: 2, selected_version_count: 2 };
    const hits = [
        { evidence_id: 'e1', source_version_id: 'v1', quote: 'First', locator: { page_index: 0 } },
        { evidence_id: 'e2', source_version_id: 'v2', quote: 'Second' },
    ];
    const { api, requests } = harness(() => json({ hits, retrieval }));
    expect(await api.searchEvidence('n', 'research', ['v1', 'v2'], readTurnContext()!)).toEqual({
        hits: [{ evidence_id: 'e1', source_version_id: 'v1', quote: 'First', page_index: 0 }, { evidence_id: 'e2', source_version_id: 'v2', quote: 'Second' }], retrieval,
    });
    expect(requests[0]!.path).toBe('/personal/search');
    expect(JSON.parse(requests[0]!.body as string)).toEqual({ notebook_id: 'n', query: 'research', source_version_ids: ['v1', 'v2'], retrieval_mode: 'lexical' });
});

it('returns an empty evidence result when no matches or retrieval metadata exist', async () => {
    const { api } = harness(() => json({ hits: [] }));
    expect(await api.searchEvidence('n', 'unmatched', [], readTurnContext()!)).toEqual({ hits: [] });
});

it('preserves an already-imported receipt without requiring a queued job', async () => {
    const result = { id: 'r', url: 'https://example.invalid/article', title: 'Title', snippet: '', domain: 'example.invalid' };
    const existing = { state: 'already_imported', source_id: 's', source_version_id: 'v', job_id: null, url: result.url, warning: 'Already imported' };
    const { api } = harness(() => json(existing));
    expect(await api.importWeb('n', result, 'key', readTurnContext()!)).toEqual(existing);
});

it('does not dispatch a source search that was cancelled before it started', async () => {
    const controller = new AbortController();
    controller.abort();
    const {api, requests} = harness(() => json({hits: []}));
    await expect(api.searchEvidence('n', 'new query', [], readTurnContext()!, controller.signal))
        .rejects.toMatchObject({reason: 'superseded'});
    expect(requests).toHaveLength(0);
});

it('cancels an old search response without reading it after a new search replaces it', async () => {
    const controller = new AbortController();
    let cancelled = 0, pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
        pull(target) {
            pulled++;
            target.enqueue(new TextEncoder().encode('{"hits":[]}'));
            target.close();
        },
        cancel() { cancelled++; },
    }, {highWaterMark: 0});
    const {api} = harness(async () => {
        controller.abort();
        return new Response(stream);
    });
    await expect(api.searchEvidence('n', 'previous query', [], readTurnContext()!, controller.signal))
        .rejects.toMatchObject({kind: 'retired'});
    expect([cancelled, pulled]).toEqual([1, 0]);
});
