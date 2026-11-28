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

it('keeps notebook session list, detail, updates and execution tied to their distinct routes', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const parent = { kind: 'notebook' as const, notebookId: 'notebook:one' };
    const row = { id: 'session:one', title: 'Study session', created: '2026-01-01', updated: '2026-01-02', notebook_id: parent.notebookId, message_count: 1, model_override: null };
    const message = { id: 'message:one', type: 'assistant', content: 'Summary', timestamp: null };
    const api = createLibraryApi({ send: async r => {
        sent.push(r);
        if (r.path.includes('?notebook_id=')) return json([row]);
        if (r.path === '/chat/execute') return json({ session_id: row.id, messages: [message] });
        if (r.method === 'DELETE') return json({ success: true });
        return json({ ...row, messages: [message] });
    } });
    const chat = api.notebookChat;
    expect(await chat.list(parent, c)).toEqual([row]);
    expect(await chat.get(parent, row.id, c)).toMatchObject({ ...row, messages: [message] });
    expect(await chat.create(parent, { title: row.title }, c, 'create')).toEqual(row);
    expect(await chat.update(parent, row.id, { title: row.title, model_override: null }, c, 'update')).toEqual(row);
    expect(await chat.execute(row.id, 'Summarize', { sources: [], notes: [] }, null, c, 'execute')).toEqual([message]);
    await chat.delete(parent, row.id, c, 'delete');
    expect(sent.map(r => [r.method, r.path])).toEqual([
        ['GET', '/chat/sessions?notebook_id=notebook%3Aone'], ['GET', '/chat/sessions/session%3Aone'],
        ['POST', '/chat/sessions'], ['PUT', '/chat/sessions/session%3Aone'], ['POST', '/chat/execute'], ['DELETE', '/chat/sessions/session%3Aone']
    ]);
    expect(JSON.parse(String(sent[2]!.body))).toEqual({ title: row.title, notebook_id: parent.notebookId });
    expect(JSON.parse(String(sent[4]!.body))).toEqual({ session_id: row.id, message: 'Summarize', context: { sources: [], notes: [] } });
});

it('preserves source session identity, message request and explicit context selections', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const parent = { kind: 'source' as const, sourceId: legacySource.id };
    const row = { id: 'session:source', title: 'Read', created: '2026-01-01', updated: '2026-01-02', source_id: parent.sourceId };
    const api = createLibraryApi({ send: async r => {
        sent.push(r);
        if (r.path === '/chat/context') return json({ context: { sources: ['selected'], notes: [] }, token_count: 2, char_count: 8 });
        if (r.path.endsWith('/messages')) return new Response('study response');
        if (r.method === 'GET') return json([row]);
        return json(row);
    } });
    expect(await api.sourceChat.list(parent, c)).toEqual([row]);
    expect(await api.sourceChat.create(parent, { title: 'Read' }, c, 'new')).toEqual(row);
    expect(JSON.parse(String(sent[1]!.body))).toEqual({ title: 'Read', source_id: 'alpha:full' });
    const res = await api.sourceChat.send(parent, row.id, 'Explain', 'model:chat', c, 'send', new AbortController().signal);
    expect(await res.text()).toBe('study response');
    expect(sent[2]!.path).toBe('/sources/source%3Aalpha%3Afull/chat/sessions/session%3Asource/messages');
    expect(JSON.parse(String(sent[2]!.body))).toEqual({ message: 'Explain', model_override: 'model:chat' });
    const config = { sources: { [legacySource.id]: 'full content' as const }, notes: {} };
    expect(await api.context({ kind: 'notebook', notebookId: 'n' }, config, c)).toEqual({ context: { sources: ['selected'], notes: [] }, token_count: 2, char_count: 8 });
    expect(JSON.parse(String(sent[3]!.body))).toEqual({ notebook_id: 'n', context_config: config });
});

it('keeps source processing receipts, notebook association and insight operations separate', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [], id = legacySource.id;
    const insight = { id: 'insight:one', source_id: id, insight_type: 'Summary', content: 'Result', created: null, updated: null };
    const api = createLibraryApi({ send: async r => {
        sent.push(r);
        if (r.path === '/embed') return json({ success: true, item_id: id, item_type: 'source', command_id: 'command:embed' });
        if (r.path.startsWith('/commands/jobs/')) return json({ job_id: 'command:embed', status: 'completed' });
        if (r.path.endsWith('/insights')) return r.method === 'GET' ? json([insight]) : json({ status: 'pending', source_id: id, transformation_id: 'summary', command_id: 'command:summary' });
        if (r.path.startsWith('/insights/') && r.method === 'GET') return json(insight);
        if (r.path.endsWith('/retry')) return json(sourceDetail);
        return json({ success: true });
    } });
    expect(await api.sources.retry(id, c, 'retry')).toMatchObject({ id });
    await api.associations.set('n', id, true, c, 'link');
    await api.associations.set('n', id, false, c, 'unlink');
    expect(await api.insights.list(id, c)).toEqual([insight]);
    expect(await api.insights.get(insight.id, c)).toEqual(insight);
    expect(await api.insights.create(id, 'summary', c, 'summary')).toEqual({ commandId: 'command:summary', sourceId: id, transformationId: 'summary' });
    await api.insights.delete(insight.id, c, 'delete-insight');
    expect(await api.embed(id, c, 'embed')).toEqual({ commandId: 'command:embed' });
    expect(await api.command('command:embed', c)).toEqual({ job_id: 'command:embed', status: 'completed' });
    await api.sources.delete(id, c, 'delete-source');
    expect(sent.slice(1,3).map(r => [r.method,r.path])).toEqual([['POST','/notebooks/n/sources/source%3Aalpha%3Afull'],['DELETE','/notebooks/n/sources/source%3Aalpha%3Afull']]);
    expect(JSON.parse(String(sent[7]!.body))).toEqual({ item_id:id, item_type:'source', async_processing:false });
});

it('loads language, model and transformation options without inventing missing defaults', async () => {
    const c = sourceContext();
    const api = createLibraryApi({ send: async r => json({
        '/languages': [{ code: 'zh', name: 'Chinese' }],
        '/models/defaults': { default_chat_model: 'model:chat', default_embedding_model: null },
        '/transformations': [{ id: 'summary', title: 'Summary', description: '', apply_default: false }],
        '/models': [{ id: 'model:chat', name: 'Chat', type: 'language', provider: null }]
    }[r.path]) });
    expect(await api.metadata.languages(c)).toEqual([{ code: 'zh', name: 'Chinese' }]);
    expect(await api.metadata.defaults(c)).toEqual({ default_chat_model:'model:chat', default_embedding_model:null });
    expect(await api.metadata.transformations(c)).toEqual([{ id:'summary',title:'Summary',description:'',apply_default:false }]);
    expect(await api.metadata.models(c)).toEqual([{ id:'model:chat',name:'Chat',type:'language',provider:null }]);
});
