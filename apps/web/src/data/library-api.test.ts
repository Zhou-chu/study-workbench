import { expect, it } from 'vitest';
import { createLibraryApi, parseLibrarySource } from './library-api';
import { sourceContext } from '../test/source-fixtures';
import { legacySource, sourceDetail } from '../test/library-fixtures';
import { json } from '../test/notebook-fixtures';
import { type RequestSpec } from '@study/web-transport';
it('parses nullable producer fields without exposing server paths or inventing evidence', () => {
    const row = parseLibrarySource({ ...sourceDetail, title: null, topics: null, full_text: null, notebooks: null, command_id: null, processing_info: { submission_unknown: true } }, true);
    expect(row).toMatchObject({ title: null, topics: null, full_text: null, notebooks: null, submissionUnknown: true, asset: { hasFile: true } });
    expect(JSON.stringify(row)).not.toContain('/private/');
    expect(row).not.toHaveProperty('versions');
});
it('narrows metadata PUT and preserves complete opaque source identity', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [], api = createLibraryApi({ send: async (r) => { sent.push(r); return json(sourceDetail); } });
    await api.sources.update(legacySource.id, { title: 'Changed', topics: [], content: 'forbidden' } as {
        title: string;
        topics: string[];
    }, c, 'one');
    expect(sent[0]).toMatchObject({ method: 'PUT', path: '/sources/source%3Aalpha%3Afull' });
    expect(JSON.parse(String(sent[0]!.body))).toEqual({ title: 'Changed', topics: [] });
});
it('uses the exact retained File in multipart without a filesystem path or a manual content-type', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [], file = new File(['body'], 'paper.txt'), api = createLibraryApi({ send: async (r) => { sent.push(r); return json(sourceDetail); } });
    await api.sources.create({ type: 'upload', file, notebooks: [], transformations: [], embed: false }, c, 'one');
    const body = sent[0]!.body as FormData;
    expect(body.get('file')).toBe(file);
    expect(body.get('notebooks')).toBe('[]');
    expect(body.has('notebook_id')).toBe(false);
    expect(body.has('file_path')).toBe(false);
    expect(body.get('async_processing')).toBe('true');
    expect(body.get('embed')).toBe('false');
});
it.each([false, true])('retains submission-unknown classification with optional real IDs (%s)', async (ids) => {
    const api = createLibraryApi({ send: async () => json({ detail: { code: 'COMMAND_SUBMISSION_UNKNOWN', retry_safe: false, ...(ids ? { resource_id: 'source:known', command_id: 'command:known' } : {}) } }, 409) }), c = sourceContext();
    await expect(api.sources.create({ type: 'text', content: 'body', notebooks: [], transformations: [], embed: false }, c, 'one')).rejects.toMatchObject({ kind: 'unknown', resourceId: ids ? 'source:known' : undefined, commandId: ids ? 'command:known' : undefined });
});
it('rejects a mismatching insight parent and exact command identity', async () => {
    const c = sourceContext(), api = createLibraryApi({ send: async (r) => r.path.includes('/insights') ? json([{ id: 'source_insight:x', source_id: 'source:other', insight_type: 'x', content: 'x', created: null, updated: null }]) : json({ job_id: 'command:other', status: 'completed' }) });
    await expect(api.insights.list(legacySource.id, c)).rejects.toMatchObject({ kind: 'invalid' });
    await expect(api.command('command:expected', c)).rejects.toMatchObject({ kind: 'invalid' });
});
it('does not convert HTTP read errors into an empty list', async () => {
    const api = createLibraryApi({ send: async () => json({ detail: 'failure' }, 503) });
    await expect(api.sources.list({ limit: 30 }, sourceContext())).rejects.toMatchObject({ kind: 'unknown' });
});

it('loads source detail, list and processing state through their distinct routes', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const api = createLibraryApi({ send: async (r) => {
        sent.push(r);
        if (r.path.endsWith('/status')) return json({ status: 'processing', command_id: 'command:scheduled', processing_info: { submission_unknown: true } });
        if (r.path.startsWith('/sources?')) return json([legacySource]);
        return json(sourceDetail);
    } });
    expect(await api.sources.list({ limit: 30 }, c)).toMatchObject([{ id: legacySource.id, title: legacySource.title }]);
    expect(await api.sources.get(legacySource.id, c)).toMatchObject({ full_text: sourceDetail.full_text, notebooks: ['n'] });
    expect(await api.sources.status(legacySource.id, c)).toEqual({ status: 'processing', command_id: 'command:scheduled', submissionUnknown: true });
    expect(sent.map(r => r.method)).toEqual(['GET', 'GET', 'GET']);
    expect(sent[0]!.path).toContain('limit=30');
    expect(sent[2]!.path).toBe('/sources/source%3Aalpha%3Afull/status');
});

it.each(['text', 'link'] as const)('serializes %s imports with explicit notebook and transformation choices', async (type) => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const api = createLibraryApi({ send: async (r) => { sent.push(r); return json(sourceDetail); } });
    await api.sources.create({ type, title: 'Paper', ...(type === 'text' ? { content: 'Body' } : { url: 'https://example.test/paper' }), notebooks: ['n'], transformations: ['summary'], embed: true }, c, 'request');
    const body = sent[0]!.body as FormData;
    expect(body.get('title')).toBe('Paper');
    expect(body.get('notebooks')).toBe('["n"]');
    expect(body.get('transformations')).toBe('["summary"]');
    expect(body.get('embed')).toBe('true');
    expect(body.get(type === 'text' ? 'content' : 'url')).toBe(type === 'text' ? 'Body' : 'https://example.test/paper');
    expect(body.has(type === 'text' ? 'url' : 'content')).toBe(false);
});

it('lists distinct search results in producer order and keeps null titles', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const api = createLibraryApi({ send: async r => { sent.push(r); return json({ results: [
        { parent_id: 'source:a', title: 'Paper A' }, { parent_id: 'source:a', title: 'Duplicate' }, { parent_id: 'source:b', title: null }
    ] }); } });
    expect(await api.associations.search('paper', c)).toEqual([{ id: 'source:a', title: 'Paper A' }, { id: 'source:b', title: null }]);
    expect(JSON.parse(String(sent[0]!.body))).toMatchObject({ query: 'paper', type: 'text', search_sources: true, search_notes: false });
});

it('returns source download bytes and a separate availability check', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const api = createLibraryApi({ send: async r => {
        sent.push(r);
        return new Response(r.method === 'HEAD' ? null : 'document', { headers: { 'Content-Disposition': 'attachment; filename=paper.txt' } });
    } });
    expect(await api.sources.available(legacySource.id, c)).toBe(true);
    const result = await api.sources.download(legacySource.id, c);
    const contents = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsText(result.blob); });
    expect(contents).toBe('document');
    expect(result.disposition).toBe('attachment; filename=paper.txt');
    expect(sent.map(r => r.method)).toEqual(['HEAD', 'GET']);
});
