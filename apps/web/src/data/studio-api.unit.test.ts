import { expect, it } from 'vitest';
import { parseWorkbenchNote, parseScope, parseStudioJob, createStudioApi, noteForEditor, parseCitation } from './studio-api';
import { sourceContext } from '../test/source-fixtures';
import { json } from '../test/notebook-fixtures';
import { producerCitation, producerScope, producerMapping } from '../test/studio-fixtures';

it('accepts and preserves only the exact legacy empty note scope sentinel', () => { expect(parseWorkbenchNote({ id: 'note:1', revision: 1, title: 'T', content: 'C', citations: [], scope_snapshot: {} }).scope_snapshot).toEqual({}); expect(() => parseScope({})).toThrow(); expect(() => parseWorkbenchNote({ id: 'note:1', revision: 1, scope_snapshot: { unexpected: true } })).toThrow(); });

it('accepts the actual read-only download success without claiming a remote-write ACK', () => { const a = { artifact_id: 'artifact_1', notebook_id: 'n', mime_type: 'audio/wav', sha256: 'a'.repeat(64), byte_size: 4 }; const result = parseStudioJob({ job_id: 'j', notebook_id: 'n', operation: 'download', idempotency_key: 'k', state: 'succeeded', submission_state: 'not_submitted', result: { downloaded: true, artifact: a } }, { jobId: 'j', notebookId: 'n', operation: 'download', idempotencyKey: 'k' }); expect(result).toMatchObject({ submissionState: 'not_submitted', downloaded: true, artifact: { artifact_id: 'artifact_1' } }); });

it('rejects a successful note write receipt for a different notebook', async () => { const c = sourceContext(); const api = createStudioApi({ send: async () => json({ id: 'note:1', revision: 1, title: 'T', content: 'C', citations: [], scope_snapshot: {}, notebook_id: 'other' }) }); await expect(api.createNote('n', { title: 'T', content: 'C', citations: [] }, c)).rejects.toThrow(); });

it('does not relabel an incomplete personal snapshot as a native classic note', () => { expect(noteForEditor({ id: 'note:1', note_id: 'note:1', revision: 1, title: 'Personal', content: 'Text' })).toBeNull(); expect(noteForEditor({ id: 'note:1', revision: 1, title: null, content: null, note_type: 'human' })).toMatchObject({ mode: 'classic' }); });

it.each([null,'Restored archive evidence has not been verified by a fresh local extraction','Source version is unavailable; retained citation cannot be freshly verified'])('preserves producer nullable citation metadata and reason %s',reason=>{const citation=producerCitation(reason);expect(parseCitation(citation)).toEqual(citation);expect(noteForEditor({id:'note:cited',revision:7,title:'Cited',content:'Body',citations:[citation],scope_snapshot:{source_version_ids:['v-old']}})?.draft.citations).toEqual([citation]);});

it('accepts a committed personal note receipt with producer-normalized citation metadata',async()=>{const c=sourceContext(),citation=producerCitation();const note={id:'note:cited',notebook_id:'n',revision:8,title:'Cited',content:'Body',citations:[citation],scope_snapshot:{source_version_ids:['v-old']}};const api=createStudioApi({send:async()=>json(note)});expect((await api.updateNote('n',note.id,{title:note.title,content:note.content,citations:[citation],scope_snapshot:note.scope_snapshot,expected_revision:7},c)).citations).toEqual([citation]);});

it('still rejects unknown or malformed citation provenance/reason',()=>{for(const patch of [{reason:{projection_status:'unknown'}},{provenance:{projection_status:'unknown'}},{provenance:7},{reason:7},{unexpected:true}])expect(()=>parseCitation({...producerCitation(),...patch})).toThrow();});

it.each([false,true])('preserves the producer mapped scope through note reads and writes (populated=%s)',async populated=>{const scope=producerScope(populated),citation=producerCitation(),note={id:'note:mapped',notebook_id:'n',revision:8,title:'Mapped',content:'Body',citations:[citation],scope_snapshot:scope};expect(parseScope(scope)).toEqual(scope);expect(noteForEditor(note)?.draft.scope_snapshot).toEqual(scope);const requests:unknown[]=[];const api=createStudioApi({send:async r=>{requests.push(JSON.parse(String(r.body)));return json(note);}});const c=sourceContext(),payload={title:note.title,content:note.content,citations:note.citations,scope_snapshot:scope};expect((await api.createNote('n',payload,c)).scope_snapshot).toEqual(scope);expect((await api.updateNote('n',note.id,{...payload,expected_revision:7},c)).scope_snapshot).toEqual(scope);expect(requests).toEqual([payload,{...payload,expected_revision:7}]);});

it('rejects unknown or malformed mapped-scope structures without discarding them',()=>{for(const mappings of [null,[{projection_status:'unknown'}],[{...producerMapping(),unexpected:true}],[{...producerMapping(),last_checked_at:7}]])expect(()=>parseScope({...producerScope(),mappings})).toThrow();});

it('lists, reads, creates, updates and deletes classic notes through the ordinary routes', async () => {
    const note = { id: 'note:1', revision: 2, title: 'Title', content: 'Body', note_type: 'human' };
    const requests: unknown[] = [];
    const c = sourceContext();
    const api = createStudioApi({send: async r => {
        requests.push([r.method, r.path, r.body ? JSON.parse(String(r.body)) : null]);
        return json(r.method === 'DELETE' ? {message: 'Note deleted successfully'} : r.path.includes('?') ? [note] : note);
    }});
    expect(await api.listClassic('n', c)).toEqual([note]);
    expect(await api.readClassic(note.id, c)).toEqual(note);
    expect(await api.createClassic('n', {content:'Body', note_type:'human'}, c)).toEqual(note);
    expect(await api.updateClassic(note.id, {title:'Title', expected_revision:1}, c)).toEqual(note);
    await api.deleteClassic(note.id, c);
    expect(requests).toEqual([
        ['GET','/notes?notebook_id=n',null], ['GET','/notes/note%3A1',null],
        ['POST','/notes',{content:'Body',note_type:'human',notebook_id:'n'}],
        ['PUT','/notes/note%3A1',{title:'Title',expected_revision:1}], ['DELETE','/notes/note%3A1',null]
    ]);
});

it('submits, polls and cancels a portable export with its exact job binding', async () => {
    const c=sourceContext(), requests: unknown[]=[];
    const base={job_id:'j',notebook_id:'n',operation:'portable_export',idempotency_key:'k',submission_state:'confirmed'};
    const api=createStudioApi({send:async r=>{
        requests.push([r.method,r.path,r.body?JSON.parse(String(r.body)):null]);
        return r.path.endsWith('/exports')?json({...base,state:'queued'},202):
            r.path.endsWith('/cancel')?json({...base,state:'cancelled'}):
            json({...base,state:'succeeded',result:{export_id:'export:1',download_url:'/api/personal/exports/export:1/download'}});
    }});
    const binding={jobId:'j',notebookId:'n',operation:'portable_export' as const,idempotencyKey:'k'};
    expect(await api.exportPortable('n','k',c)).toMatchObject({state:'queued',jobId:'j'});
    expect(await api.job(binding,c)).toMatchObject({state:'succeeded',exportId:'export:1'});
    expect(await api.cancel(binding,c)).toMatchObject({state:'cancelled'});
    expect(requests).toEqual([['POST','/personal/notebooks/n/exports',{idempotency_key:'k'}],['GET','/personal/jobs/j',null],['POST','/personal/jobs/j/cancel',null]]);
});

it('imports a portable notebook file and preserves the returned mapping and counts',async()=>{
    const c=sourceContext(), file=new File(['archive'],'notebook.zip',{type:'application/zip'});
    const receipt={notebook_id:'new',id_map:{old:'new'},entity_counts:{notes:2},missing:[],warnings:['source excluded']};
    const api=createStudioApi({send:async r=>{
        expect(r.method).toBe('POST');expect(r.path).toBe('/personal/imports/portable');
        expect(r.body).toBeInstanceOf(FormData);expect((r.body as FormData).get('file')).toEqual(file);
        return json(receipt,201);
    }});
    expect(await api.importPortable(file,'old',c)).toEqual(receipt);
});

it('lists remote artifacts and capabilities and submits an ordinary audio generation',async()=>{
    const c=sourceContext(), remote={id:'a',title:'Audio',kind:'audio',status:'ready',remote_source_ids:['s']};
    const payload={remote_notebook_id:'remote',remote_source_ids:['s'],source_version_ids:['v'],language:'zh',idempotency_key:'k'};
    const api=createStudioApi({send:async r=>{
        if(r.path.endsWith('/capabilities'))return json({operations:[{name:'audio',support:'supported'}]});
        if(r.method==='GET')return json([remote]);
        expect(JSON.parse(String(r.body))).toEqual(payload);
        return json({job_id:'j',notebook_id:'n',operation:'audio',idempotency_key:'k',state:'succeeded',submission_state:'confirmed',result:{downloaded:false,artifact:remote}});
    }});
    expect(await api.capabilities(c)).toEqual([{name:'audio',support:'supported'}]);
    expect(await api.remoteArtifacts('remote',c)).toEqual([remote]);
    expect(await api.audio('n',payload,c)).toMatchObject({downloaded:false,artifact:remote});
});

it('downloads an ordinary ZIP export with its declared content type',async()=>{
    const c=sourceContext();
    const api=createStudioApi({send:async r=>{
        expect(r.method).toBe('GET');expect(r.path).toBe('/personal/exports/export%3A1/download');
        return new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'application/zip','content-length':'3'}});
    }});
    const download=await api.downloadExport('export:1',c);
    expect(download.type).toBe('application/zip');expect(download.size).toBe(3);
});

it.each(['note','turn'] as const)('promotes an ordinary %s into a source snapshot and retains its provenance', async kind => {
    const c=sourceContext();
    const origin=kind==='note'?{kind,id:'note:1',revision:2}:{kind,id:'turn:1'};
    const provenance={kind:'derived',origin_kind:kind,origin_id:origin.id,
        ...(kind==='note'?{note_revision:2}:{}),origin_title:'Study notes',
        captured_at:'2026-12-01T10:00:00Z',content_sha256:'a'.repeat(64),
        authorship:'human',scope_snapshot:{source_version_ids:['v-old']},citations:[producerCitation()]};
    const receipt={source_id:'source:1',source_version_id:'v-new',job_id:'j',
        status:'ready',embedding_status:'not_requested',existing:false,provenance};
    const api=createStudioApi({send:async r=>{
        expect(r.method).toBe('POST');
        expect(r.path).toBe('/personal/notebooks/notebook%3A1/source-snapshots');
        expect(JSON.parse(String(r.body))).toEqual(kind==='note'
            ?{origin_kind:'note',note_id:'note:1',expected_revision:2,idempotency_key:'k'}
            :{origin_kind:'turn',turn_id:'turn:1',idempotency_key:'k'});
        return json(receipt);
    }});
    expect(await api.promote({notebookId:'notebook:1',origin,idempotencyKey:'k'},c)).toEqual(receipt);
});

it.each([[409,'NOTE_REVISION_CONFLICT'],[428,'NOTE_REVISION_REQUIRED']] as const)('surfaces note revision conflict %s without losing the reason',async(status,code)=>{
    const c=sourceContext();
    const api=createStudioApi({send:async()=>json({detail:{code}},status)});
    await expect(api.updateClassic('note:1',{content:'Edited notes',expected_revision:2},c))
        .rejects.toMatchObject({kind:'conflict',status});
});

it('downloads a generated audio artifact and preserves its MIME type and size',async()=>{
    const c=sourceContext(), data=new Uint8Array([1,2,3,4]);
    const digest=await crypto.subtle.digest('SHA-256',data);
    const sha256=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
    const artifact={artifact_id:'audio:1',notebook_id:'n',mime_type:'audio/wav',byte_size:data.length,sha256};
    const api=createStudioApi({send:async r=>{
        expect(r.method).toBe('GET');
        expect(r.path).toBe('/personal/artifacts/audio%3A1/download');
        return new Response(data,{headers:{'content-type':'audio/wav','content-length':String(data.length)}});
    }});
    const blob=await api.downloadArtifact(artifact,'n',c);
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(data.length);
});

it('does not confirm an audio download that only reported remote generation', async () => {
    const remote = {id:'remote-audio',title:'Seminar',kind:'audio',status:'ready',remote_source_ids:['s']};
    const c = sourceContext();
    const api = createStudioApi({send: async r => {
        expect(r.path).toBe('/personal/notebooklm/artifacts/remote-audio/download');
        expect(JSON.parse(String(r.body))).toEqual({notebook_id:'n',remote_notebook_id:'remote',idempotency_key:'k'});
        return json({job_id:'j',notebook_id:'n',operation:'download',idempotency_key:'k',
            state:'succeeded',submission_state:'not_submitted',result:{downloaded:false,artifact:remote}});
    }});
    await expect(api.downloadRemote('n','remote','remote-audio','k',c)).rejects.toMatchObject({kind:'invalid'});
});

it('accepts a finished download only with a local artifact receipt', async () => {
    const c = sourceContext();
    const artifact = {artifact_id:'audio:2',notebook_id:'n',mime_type:'audio/wav',sha256:'a'.repeat(64),byte_size:128};
    const api = createStudioApi({send: async () => json({job_id:'j',notebook_id:'n',operation:'download',
        idempotency_key:'k',state:'succeeded',submission_state:'not_submitted',result:{downloaded:true,artifact}})});
    expect(await api.downloadRemote('n','remote','remote-audio','k',c)).toMatchObject({state:'succeeded',downloaded:true,artifact});
});

it('keeps a queued remote download observable without promising it has been saved', async () => {
    const c = sourceContext();
    const api = createStudioApi({send: async () => json({job_id:'j',notebook_id:'n',operation:'download',
        idempotency_key:'k',state:'queued',submission_state:'not_submitted'},202)});
    const result = await api.downloadRemote('n','remote','remote-audio','k',c);
    expect(result).toMatchObject({state:'queued',jobId:'j'});
    expect(result.downloaded).toBeUndefined();
    expect(result.artifact).toBeUndefined();
});
