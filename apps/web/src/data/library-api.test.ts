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
        if (r.path.startsWith('/notebooks/')) return json({ message: r.method === 'POST'
            ? 'Source linked to notebook successfully' : 'Source removed from notebook successfully' });
        if (r.path.startsWith('/insights/')) return json({ message: 'Insight deleted successfully' });
        return json({ message: 'Source deleted successfully' });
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

it('keeps podcast episode profile CRUD and duplication receipts distinct', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const input = { name: 'Lecture', description: 'Short lesson', speaker_config: 'speaker:one', default_briefing: 'Explain the source', num_segments: 3 };
    const profile = { id: 'episode:one', ...input };
    const api = createLibraryApi({ send: async r => {
        sent.push(r);
        if (r.method === 'GET') return json([profile]);
        if (r.method === 'DELETE') return json({ message: 'Deleted' });
        if (r.path.endsWith('/duplicate')) return json({ ...profile, id: 'episode:two' });
        return json(profile);
    } });
    expect(await api.episodeProfiles.list(c)).toEqual([profile]);
    expect(await api.episodeProfiles.create(input, c, 'create')).toEqual(profile);
    expect(await api.episodeProfiles.update(profile.id, input, c, 'update')).toEqual(profile);
    expect(await api.episodeProfiles.duplicate(profile.id, c, 'copy')).toEqual({ ...profile, id: 'episode:two' });
    await api.episodeProfiles.delete(profile.id, c, 'delete');
    expect(sent.map(r => [r.method, r.path, r.operationKey])).toEqual([
        ['GET', '/episode-profiles', undefined], ['POST', '/episode-profiles', 'create'],
        ['PUT', '/episode-profiles/episode%3Aone', 'update'], ['POST', '/episode-profiles/episode%3Aone/duplicate', 'copy'],
        ['DELETE', '/episode-profiles/episode%3Aone', 'delete']
    ]);
    expect(JSON.parse(String(sent[1]!.body))).toEqual(input);
    expect(JSON.parse(String(sent[2]!.body))).toEqual(input);
});

it('lists podcast speakers and retains their configured voices', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const input = { name: 'Two hosts', description: '', voice_model: null, speakers: [{ name: 'Host', voice: 'one' }, { name: 'Guest', voice: 'two' }] };
    const profile = { id: 'speaker:one', ...input };
    const api = createLibraryApi({ send: async r => { sent.push(r); return json(r.method === 'GET' ? [profile] : profile); } });
    expect(await api.speakerProfiles.list(c)).toEqual([profile]);
    expect(await api.speakerProfiles.create(input, c, 'create-speakers')).toEqual(profile);
    expect(sent.map(r => [r.method, r.path])).toEqual([['GET', '/speaker-profiles'], ['POST', '/speaker-profiles']]);
    expect(JSON.parse(String(sent[1]!.body))).toEqual(input);
});

it('keeps podcast generation, retry, audio and deletion independent', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const episode = { id: 'podcast:one', name: 'Lecture', episode_profile: {}, speaker_profile: {}, briefing: 'Explain', audio_url: '/api/podcasts/episodes/podcast%3Aone/audio', job_status: 'completed' };
    const input = { episode_profile: 'episode:one', speaker_profile: 'speaker:one', episode_name: 'Lecture', content: 'A source excerpt' };
    const signal = new AbortController().signal;
    const api = createLibraryApi({ send: async r => {
        sent.push(r);
        if (r.path.endsWith('/audio')) return new Response('audio', { headers: { 'Content-Disposition': 'attachment; filename=lecture.mp3' } });
        if (r.method === 'DELETE') return json({ episode_id: episode.id, message: 'Deleted' });
        if (r.path.endsWith('/retry')) return json({ job_id: 'job:retry', message: 'Queued' });
        if (r.method === 'POST') return json({ ...input, status: 'submitted', job_id: 'job:one', message: 'Queued' });
        return json([episode]);
    } });
    expect(await api.podcasts.list(c)).toEqual([episode]);
    expect(await api.podcasts.generate(input, c, 'generate')).toEqual({ job_id: 'job:one', status: 'submitted' });
    expect(await api.podcasts.retry(episode.id, c, 'retry')).toEqual({ job_id: 'job:retry' });
    expect(await api.podcasts.audio(episode, c, signal)).toMatchObject({ disposition: 'attachment; filename=lecture.mp3' });
    await api.podcasts.delete(episode.id, c, 'delete');
    expect(sent.map(r => [r.method, r.path])).toEqual([
        ['GET', '/podcasts/episodes'], ['POST', '/podcasts/generate'], ['POST', '/podcasts/episodes/podcast%3Aone/retry'],
        ['GET', '/podcasts/episodes/podcast%3Aone/audio'], ['DELETE', '/podcasts/episodes/podcast%3Aone']
    ]);
    expect(JSON.parse(String(sent[1]!.body))).toEqual(input);
});

it('searches explicitly selected notebooks and preserves producer result order', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const scope = { question: 'energy', mode: 'search' as const, searchType: 'vector' as const, includeSources: true, includeNotes: false, notebooks: ['notebook:one', 'notebook:two'] };
    const results = [{ parent_id: 'source:a', score: .9 }, { parent_id: 'source:b', score: .7 }];
    const api = createLibraryApi({ send: async r => { sent.push(r); return json({ results, total_count: 2, search_type: 'vector' }); } });
    expect(await api.search.submit(scope, c)).toEqual({ results, total_count: 2, search_type: 'vector' });
    expect(sent[0]).toMatchObject({ method: 'POST', path: '/search' });
    expect(JSON.parse(String(sent[0]!.body))).toEqual({ query: 'energy', type: 'vector', search_sources: true, search_notes: false, limit: 100, minimum_score: .2, notebook_ids: scope.notebooks });
});

it('opens a global question response with the selected models and notebook scope', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [], signal = new AbortController().signal;
    const scope = { question: 'Explain the result', mode: 'ask' as const, searchType: 'text' as const, includeSources: true, includeNotes: true, notebooks: ['notebook:one'] };
    const models = { strategy_model: 'model:plan', answer_model: 'model:answer', final_answer_model: 'model:final' };
    const response = new Response('event: done\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    const api = createLibraryApi({ send: async r => { sent.push(r); return response; } });
    expect(await api.search.ask(scope, models, c, signal)).toBe(response);
    expect(sent[0]).toMatchObject({ method: 'POST', path: '/search/ask', signal });
    expect(JSON.parse(String(sent[0]!.body))).toEqual({ question: scope.question, ...models, notebook_ids: scope.notebooks });
});

it('does not dispatch incomplete global search or question forms', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [], signal = new AbortController().signal;
    const scope = { question: '   ', mode: 'search' as const, searchType: 'text' as const, includeSources: true, includeNotes: false, notebooks: [] };
    const api = createLibraryApi({ send: async r => { sent.push(r); return json({}); } });
    await expect(api.search.submit(scope, c)).rejects.toThrow();
    await expect(api.search.ask({ ...scope, question: 'Science', mode: 'ask' }, { strategy_model: '', answer_model: 'model:answer', final_answer_model: 'model:final' }, c, signal)).rejects.toThrow();
    expect(sent).toEqual([]);
});

it.each([[404, 'missing'], [400, 'rejected'], [408, 'unknown']] as const)('preserves ordinary source HTTP failure %s as %s', async (status, kind) => {
    const api = createLibraryApi({ send: async () => new Response('Unavailable', { status }) });
    await expect(api.sources.list({ limit: 30 }, sourceContext())).rejects.toMatchObject({ kind, status });
});

it('reports a malformed successful source response without fabricating a list', async () => {
    const api = createLibraryApi({ send: async () => new Response('Not JSON') });
    await expect(api.sources.list({ limit: 30 }, sourceContext())).rejects.toMatchObject({ kind: 'invalid' });
});

it('does not submit incomplete imports or podcast forms', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const api = createLibraryApi({ send: async r => { sent.push(r); return json(sourceDetail); } });
    const base = { notebooks: [], transformations: [], embed: false };
    await expect(api.sources.create({ ...base, type: 'upload' }, c, 'upload')).rejects.toThrow();
    await expect(api.sources.create({ ...base, type: 'link', url: ' ' }, c, 'link')).rejects.toThrow();
    await expect(api.sources.create({ ...base, type: 'text', content: '' }, c, 'text')).rejects.toThrow();
    await expect(api.podcasts.generate({ episode_profile: 'episode:one', speaker_profile: 'speaker:one', episode_name: '', content: 'Text' }, c, 'podcast')).rejects.toThrow();
    expect(sent).toEqual([]);
});

it('represents a source whose optional asset and processing metadata have not arrived', () => {
    const source = parseLibrarySource({ ...sourceDetail, asset: null, processing_info: null, file_available: null, insights_count: 0 });
    expect(source).toMatchObject({ asset: null, submissionUnknown: false, file_available: null, insights_count: 0 });
    expect(source).not.toHaveProperty('full_text');
});

it.each([null, {}, { ...sourceDetail, embedded: 'unknown' }, { ...sourceDetail, embedded_chunks: -1 },
    { ...sourceDetail, title: 42 }, { ...sourceDetail, topics: 'not an array' }])
('rejects incomplete or malformed source metadata from the ordinary producer (%#)', value => {
    expect(() => parseLibrarySource(value)).toThrow();
});

it('preserves a title-only edit and a topics-only edit', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const api = createLibraryApi({ send: async r => { sent.push(r); return json(sourceDetail); } });
    await api.sources.update(sourceDetail.id, { title: 'New title' }, c, 'title');
    await api.sources.update(sourceDetail.id, { topics: ['Energy'] }, c, 'topics');
    expect(sent.map(r => JSON.parse(String(r.body)))).toEqual([{ title: 'New title' }, { topics: ['Energy'] }]);
});

it('keeps source sort and pagination parameters and an empty processing receipt', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const api = createLibraryApi({ send: async r => {
        sent.push(r);
        return json(r.path.endsWith('/status') ? { status: null, command_id: null, processing_info: null } : []);
    } });
    expect(await api.sources.list({ notebook_id: 'notebook:one', offset: 4, limit: 2, sort_by: 'created', sort_order: 'desc' }, c)).toEqual([]);
    expect(new URLSearchParams(sent[0]!.path.split('?')[1])).toEqual(new URLSearchParams({ notebook_id: 'notebook:one', offset: '4', limit: '2', sort_by: 'created', sort_order: 'desc' }));
    expect(await api.sources.status(sourceDetail.id, c)).toEqual({ status: null, command_id: null, submissionUnknown: false });
});

it.each([
    [404, 'missing'],
    [422, 'rejected'],
    [408, 'unknown'],
    [502, 'unknown'],
] as const)('classifies a source status HTTP %i as %s instead of an empty receipt', async (status, kind) => {
    const api = createLibraryApi({ send: async () => new Response('Request failed', { status }) });
    await expect(api.sources.status(legacySource.id, sourceContext())).rejects.toMatchObject({ kind, status });
});

it('preserves the source and command identifiers when retry submission is uncertain', async () => {
    const c = sourceContext(), sent: RequestSpec[] = [];
    const api = createLibraryApi({ send: async request => {
        sent.push(request);
        return json({ detail: { code: 'COMMAND_SUBMISSION_UNKNOWN', resource_id: legacySource.id, command_id: 'command:pending' } }, 409);
    } });
    await expect(api.sources.retry(legacySource.id, c, 'retry-once')).rejects.toMatchObject({
        kind: 'unknown', resourceId: legacySource.id, commandId: 'command:pending',
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'POST', path: '/sources/source%3Aalpha%3Afull/retry', operationKey: 'retry-once' });
});

it.each([
    null,
    [],
    { success: true },
    { message: ' \n ' },
    { message: 42 },
    { message: 'not applied', success: false },
].map(payload => ({ payload })))('does not report a library mutation successful without a usable receipt: $payload', async ({ payload }) => {
    const c = sourceContext(), calls: RequestSpec[] = [], id = legacySource.id;
    const api = createLibraryApi({ send: async request => { calls.push(request); return json(payload); } });
    const operations = [
        () => api.sources.delete(id, c, 'delete-source'),
        () => api.insights.delete('insight:one', c, 'delete-insight'),
        () => api.associations.set('notebook:one', id, true, c, 'link'),
        () => api.associations.set('notebook:one', id, false, c, 'unlink'),
    ];
    for (const operation of operations)
        await expect(operation()).rejects.toMatchObject({ kind: 'invalid' });
    expect(calls).toHaveLength(operations.length);
});

it.each([{ message: '  ' }, { message: 'Not applied', success: false }])(
    'does not confirm podcast mutations when the service cannot acknowledge them: %j', async receipt => {
        const c = sourceContext(), calls: RequestSpec[] = [], target = 'podcast:one';
        const input = { episode_profile: 'episode:one', speaker_profile: 'speaker:one', episode_name: 'Lecture', content: 'Excerpt' };
        const api = createLibraryApi({ send: async request => {
            calls.push(request);
            return json({ ...input, status: 'submitted', episode_id: target, job_id: 'job:one', ...receipt });
        } });
        const operations = [
            () => api.episodeProfiles.delete('episode:one', c, 'delete-profile'),
            () => api.speakerProfiles.delete('speaker:one', c, 'delete-speaker'),
            () => api.podcasts.delete(target, c, 'delete'),
            () => api.podcasts.generate(input, c, 'generate'),
            () => api.podcasts.retry(target, c, 'retry'),
        ];
        const results = await Promise.allSettled(operations.map(operation => operation()));
        expect(results).toEqual(operations.map(() => ({ status: 'rejected', reason: expect.objectContaining({ kind: 'invalid' }) })));
        expect(calls.map(r => r.operationKey)).toEqual(['delete-profile', 'delete-speaker', 'delete', 'generate', 'retry']);
    }
);
