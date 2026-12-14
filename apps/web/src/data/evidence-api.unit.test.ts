import { expect, it } from 'vitest';
import { createEvidenceApi, parseReaderDetail } from './evidence-api';
import { sourceContext } from '../test/source-fixtures';
import { readerDetail } from '../test/reader-fixtures';
import { json } from '../test/notebook-fixtures';
import { sessionCoordinator } from '@study/web-transport';
import { createHash } from 'node:crypto';
const request = { notebookId: 'n', source_version_id: 'v-old', evidence_id: 'e-old', extraction_id: null };
const bytes = new TextEncoder().encode('%PDF-1.7\nfixture');
const version = { source_version_id: 'v-old', mime_type: 'application/pdf', byte_size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };

it('allowlists the retained extraction and rejects mismatched evidence, version or notebook', () => { const parsed = parseReaderDetail(readerDetail(), request); expect(parsed.extraction?.extraction_id).toBe('x-old'); expect(JSON.stringify(parsed)).not.toMatch(/private|secret|file_path|credentials|error/); for (const field of ['source_version_id', 'notebook_id']) {
    const d = readerDetail();
    Object.assign(d.version, { [field]: 'wrong' });
    expect(() => parseReaderDetail(d, request)).toThrow();
} const d = readerDetail(); d.evidence[0]!.extraction_id = 'x-new'; expect(() => parseReaderDetail(d, request)).toThrow(); });

it('materializes only bounded MIME and SHA256-verified protected bytes', async () => { const c = sourceContext(); const api = createEvidenceApi({ send: async () => new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } }) }); const blob = await api.download(version, c, sessionCoordinator.current()); expect(blob.size).toBe(bytes.length); expect(blob.type).toBe('application/pdf'); });

it('rejects missing, HTML, oversized, truncated and hash-mismatched originals distinctly', async () => { for (const [response, expected] of [[json({}, 404), 'missing'], [new Response('<html/>', { headers: { 'Content-Type': 'text/html' } }), 'invalid'], [new Response(bytes, { headers: { 'Content-Type': 'application/pdf', 'Content-Length': '999999999' } }), 'invalid'], [new Response(bytes.slice(0, 4), { headers: { 'Content-Type': 'application/pdf' } }), 'interrupted'], [new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } }), 'invalid']] as const) {
    const c = sourceContext();
    const api = createEvidenceApi({ send: async () => response });
    await expect(api.download(expected === 'invalid' && response.headers.get('Content-Length') === null && response.headers.get('Content-Type') === 'application/pdf' ? { ...version, sha256: '0'.repeat(64) } : version, c, sessionCoordinator.current())).rejects.toMatchObject({ reason: expected });
} });

it('cancels oversized streaming bodies instead of blindly buffering them', async () => { let cancelled = false; const c = sourceContext(); const stream = new ReadableStream<Uint8Array>({ start(s) { s.enqueue(new Uint8Array(100)); }, cancel() { cancelled = true; } }); const api = createEvidenceApi({ send: async () => new Response(stream, { headers: { 'Content-Type': 'application/pdf' } }) }); await expect(api.download(version, c, sessionCoordinator.current())).rejects.toMatchObject({ reason: 'invalid' }); expect(cancelled).toBe(true); });

it('retains safe evidence provenance and non-independent semantics while stripping raw extras',()=>{const value=readerDetail();Object.assign(value.evidence[0]!,{provenance:{kind:'derived',origin_kind:'note',origin_id:'note-old',note_revision:3,authorship:'user',origin_title:'Synthetic note'},independent_support:false,credentials:'do-not-retain'});const detail=parseReaderDetail(value,request);expect(detail.evidence[0]).toMatchObject({independent_support:false,provenance:{kind:'derived',origin_id:'note-old',note_revision:3}});expect(JSON.stringify(detail)).not.toContain('do-not-retain');});

it.each([
 ['web_snapshot','text/markdown','/private/retained.md',true],
 ['web_snapshot','text/markdown','',false],
 ['web_snapshot','text/markdown',null,false],
 ['web_snapshot','text/markdown',undefined,null],
 ['future','text/markdown','/private/retained.md',null],
 ['web_snapshot','text/markdown',3,null],
])('F32 projects only retained Markdown presence (%s %s)',(origin,mime,path,expected)=>{
 const raw=readerDetail();
 Object.assign(raw.version,{origin,mime_type:mime,file_path:path});
 const value=parseReaderDetail(raw,request);
 expect(value).toHaveProperty('retainedMarkdown',expected);
 expect(JSON.stringify(value)).not.toMatch(/file_path|private|retained\\.md/);
});

it('rejects a shortened reader response even when the remaining JSON is readable', async () => {
    const payload = JSON.stringify(readerDetail());
    const length = new TextEncoder().encode(payload).byteLength;
    const read = (headers: HeadersInit) => createEvidenceApi({
        send: async () => new Response(payload, { headers }),
    }).detail(request, sourceContext(), sessionCoordinator.current());
    for (const headers of [{ 'Content-Length': String(length) }, {}, { 'Content-Length': '128', 'Content-Encoding': 'gzip' }] satisfies HeadersInit[]) {
        await expect(read(headers)).resolves.toMatchObject({ extraction: { extraction_id: 'x-old' } });
    }
    await expect(read({ 'Content-Length': String(length + 1), 'Content-Encoding': 'identity' })).rejects.toMatchObject({ reason: 'interrupted' });
    await expect(read({ 'Content-Length': String(length - 1) })).rejects.toMatchObject({ reason: 'interrupted' });
});

it('retires a reader request even while the previous stream is still cleaning up', async () => {
    let started!: () => void, release!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    const cleanup = new Promise<void>(resolve => { release = resolve; });
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
        start(controllerValue) { controller = controllerValue; },
        pull() { started(); },
        cancel() { return cleanup; },
    }, { highWaterMark: 0 });
    const api = createEvidenceApi({ send: async () => new Response(stream) });
    const result = api.detail(request, sourceContext(), sessionCoordinator.current())
        .then(() => 'read', error => error.kind);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await reading;
        sessionCoordinator.begin();
        controller.enqueue(bytes);
        const elapsed = new Promise(resolve => { timer = setTimeout(() => resolve('waiting for cleanup'), 100); });
        await expect(Promise.race([result, elapsed])).resolves.toBe('retired');
    } finally {
        clearTimeout(timer);
        release();
        await result;
    }
});
