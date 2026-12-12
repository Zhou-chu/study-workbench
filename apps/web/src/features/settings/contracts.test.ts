import {beforeEach,expect,it} from 'vitest';
import {canObserveCreate,canStartCreateSuccessor,parseSetupMetadata,parseCreateReceipt,createSettingsApi,parseLoginFlow,SettingsRequestError} from '../../data/settings-api';
import {parseProviderStatus} from '../../data/provider-status';
import {sourceContext} from '../../test/source-fixtures';
import {json} from '../../test/notebook-fixtures';
import {readTurnContext} from '@study/web-transport';
import {createHash} from 'node:crypto';
import {settingsMessages} from '../../i18n/settings-messages';
import {languages} from '../../i18n';
beforeEach(sourceContext);
it('projects setup metadata without credential paths, keys, or raw decryption errors',()=>{
 const out=parseSetupMetadata({encryption_configured:false,configured:{fixture:true},source:{fixture:'environment'},credentials_path:'/private',decryption_error:'private',api_key:'secret'},{fixture:true});
 expect(out).toEqual({encryption_configured:false,configured:{fixture:true},source:{fixture:'environment'},environment:{fixture:true}});
 expect(JSON.stringify(out)).not.toMatch(/private|secret/);expect(()=>parseSetupMetadata({},{})).toThrow();
});
it('preserves zero versus null quota and rejects negative or malformed quota without copying opaque fields',()=>{
 expect(parseProviderStatus({state:'connected',quota:0})).toMatchObject({quota:0});expect(parseProviderStatus({state:'connected',quota:null})).toMatchObject({quota:null});
 expect(()=>parseProviderStatus({state:'connected',quota:-1})).toThrow();
 expect(parseProviderStatus({state:'future',reason:'secret URL /private',credential:'secret'})).toEqual({state:'future',reason:null});
});
it('does not create a URL from a manual flow or retain arbitrary operator diagnostics',()=>{
 expect(parseLoginFlow({flow_id:'f',state:'unavailable',expires_at:'2026-11-09T00:00:00Z',reason:'do not paste credentials',url:'https://invalid.test'})).not.toHaveProperty('url');
 expect(()=>parseLoginFlow({flow_id:'f',state:'connected',expires_at:'not-time'})).toThrow();
});
const input={notebook_id:'n',title:'标题',idempotency_key:'original'};
const hash=createHash('sha256').update(JSON.stringify({operation:'create_notebook',request:{title:input.title}})).digest('hex');
const receipt={job_id:'owned-job',notebook_id:'n',operation:'create_notebook',provider:'notebooklm',idempotency_key:'original',request_hash:hash,request_snapshot:{title:input.title},state:'waiting_remote',submission_state:'confirmed'};
it('requires exact original create proof before admitting any dispatch-capable job observation',async()=>{
 for(const patch of [{restored_history:true},{replay_allowed:false},{request_hash:'wrong'},{notebook_id:'other'},{operation:'audio'},{provider:'other'},{idempotency_key:'other'},{request_snapshot:{title:'other'}},{state:'future'},{state:'succeeded',submission_state:'unknown',result:{remote_notebook_id:'not-confirmed'}}])await expect(parseCreateReceipt({...receipt,...patch},input)).rejects.toThrow();
 const parsed=await parseCreateReceipt(receipt,input);const requests:{path:string;method:string}[]=[];
 const api=createSettingsApi({send:async r=>{requests.push(r);return json({...receipt,state:'succeeded',result:{remote_notebook_id:'new-remote'}})}});
 expect(await api.observe(parsed,readTurnContext()!)).toMatchObject({remote_notebook_id:'new-remote'});expect(requests).toEqual([expect.objectContaining({method:'GET',path:'/personal/jobs/owned-job'})]);
 await expect(api.observe({...parsed,submission_state:'unknown'},readTurnContext()!)).rejects.toThrow();expect(requests).toHaveLength(1);
});
it.each([400,404,409,422,429])('retains exact HTTP %s without raw server body in errors',async status=>{
 const api=createSettingsApi({send:async()=>json({detail:'private path and secret'},status)});
 await expect(api.preview('n',readTurnContext()!)).rejects.toEqual(new SettingsRequestError(status));
});
it('has an explicit complete B9a translation set for every current locale',()=>{
 expect(Object.keys(settingsMessages).sort()).toEqual(languages.map(l=>l.code).sort());const keys=Object.keys(settingsMessages['en-US']).sort();
 for(const [locale,messages] of Object.entries(settingsMessages)){expect(Object.keys(messages).sort()).toEqual(keys);expect(Object.values(messages).every(v=>v.trim().length>0)).toBe(true);if(locale!=='en-US')expect(messages.manual).not.toBe(settingsMessages['en-US'].manual)}
});

it('keeps unknown submission non-actionable and permits only the producer-supported original observation and terminal successor combinations',async()=>{
 const parsed=await parseCreateReceipt(receipt,input);
 for(const state of ['queued','running']){
  expect(canObserveCreate({...parsed,state,submission_state:'not_submitted'})).toBe(true);
  expect(canObserveCreate({...parsed,state,submission_state:'unknown'})).toBe(false);
  expect(canStartCreateSuccessor({...parsed,state,submission_state:'not_submitted'})).toBe(false);
 }
 for(const state of ['failed','cancelled_local','needs_reauth']){
  expect(canStartCreateSuccessor({...parsed,state,submission_state:'not_submitted'})).toBe(true);
  for(const submission_state of ['confirmed','unknown',null])expect(canStartCreateSuccessor({...parsed,state,submission_state})).toBe(false);
 }
 expect(canObserveCreate({...parsed,state:'waiting_remote',submission_state:'not_submitted'})).toBe(false);
 expect(canStartCreateSuccessor({...parsed,state:'submission_unknown',submission_state:'unknown'})).toBe(false);
});

it('uses distinct notebook metadata, archive and deletion preview routes', async () => {
 const requests: {method:string;path:string;body?:unknown}[] = [];
 const n='notebook:research', summary={id:n,name:'Research',description:'Notes',archived:false,created:'2026-01-01',updated:'2026-01-02',source_count:3,note_count:2};
 const api=createSettingsApi({send:async r=>{
  requests.push(r);
  if(r.path.endsWith('/delete-preview'))return json({notebook_id:n,notebook_name:summary.name,note_count:2,exclusive_source_count:1,shared_source_count:2});
  if(r.method==='DELETE')return json({message:'Deleted',deleted_notes:2,deleted_sources:1,unlinked_sources:2,deleted_chat_sessions:3});
  return json({...summary,archived:r.method==='PUT'});
 }}),c=readTurnContext()!;
 expect(await api.notebook(n,c)).toEqual(summary);
 expect(await api.update(n,{archived:true},c)).toEqual({...summary,archived:true});
 expect(await api.preview(n,c)).toEqual({notebook_id:n,notebook_name:'Research',note_count:2,exclusive_source_count:1,shared_source_count:2});
 expect(await api.remove(n,true,c)).toEqual({deleted_notes:2,deleted_sources:1,unlinked_sources:2,deleted_chat_sessions:3});
 expect(requests.map(r=>[r.method,r.path])).toEqual([
  ['GET','/notebooks/notebook%3Aresearch'],['PUT','/notebooks/notebook%3Aresearch'],['GET','/notebooks/notebook%3Aresearch/delete-preview'],['DELETE','/notebooks/notebook%3Aresearch?delete_exclusive_sources=true']
 ]);
 expect(JSON.parse(String(requests[1]!.body))).toEqual({archived:true});
});

it('loads and saves explicit extraction options with confirmed settings', async () => {
 const requests: {method:string;path:string;body?:unknown;operationKey?:string}[]=[];
 const opts={default_content_processing_engine_doc:'simple',default_embedding_option:'ask',docling_ocr:false};
 const capabilities={docling_available:true,crawl4ai_available:false,crawl4ai_remote_configured:false};
 const api=createSettingsApi({send:async r=>{
  requests.push(r);
  return json(r.path==='/capabilities'?capabilities:{...opts,...(r.method==='PUT'?JSON.parse(String(r.body)):{}),unrelated:'ignored'});
 }}),c=readTurnContext()!;
 expect(await api.contentSettings(c)).toEqual(opts);
 expect(await api.extractionCapabilities(c)).toEqual(capabilities);
 expect(await api.saveContentSettings({docling_ocr:true},c,'save-ocr')).toEqual({...opts,docling_ocr:true});
 expect(requests[2]).toMatchObject({method:'PUT',path:'/settings',operationKey:'save-ocr'});
 expect(JSON.parse(String(requests[2]!.body))).toEqual({docling_ocr:true});
});

it('loads successive notebook pages and associates the selected local and remote notebook', async () => {
 const requests:{method:string;path:string;body?:unknown}[]=[];
 const api=createSettingsApi({send:async r=>{
  requests.push(r);
  if(r.path.endsWith('/notebooklm-link'))return json({notebook_id:'notebook:local',remote_notebook_id:'remote:2',connection_id:'notebooklm',link_id:'link:1',last_checked_at:'2026-01-01'});
  if(r.path.includes('?cursor='))return json({items:[{id:'remote:2',title:'Research'}],next_cursor:null,listing_complete:true,completeness_note:null});
  return json({items:[{id:'remote:1',title:'Study'}],next_cursor:'page:2',listing_complete:false,completeness_note:'Next page'});
 }}),c=readTurnContext()!;
 const first=await api.notebooks(null,c);
 expect(first).toEqual({items:[{id:'remote:1',title:'Study'}],next_cursor:'page:2',listing_complete:false,completeness_note:'Next page'});
 expect(await api.notebooks(first.next_cursor,c)).toEqual({items:[{id:'remote:2',title:'Research'}],next_cursor:null,listing_complete:true,completeness_note:null});
 expect(await api.link('notebook:local','remote:2',c)).toEqual({notebook_id:'notebook:local',remote_notebook_id:'remote:2'});
 expect(requests.map(r=>r.path)).toEqual(['/personal/notebooklm/notebooks','/personal/notebooklm/notebooks?cursor=page%3A2','/personal/notebooks/notebook%3Alocal/notebooklm-link']);
 expect(JSON.parse(String(requests[2]!.body))).toEqual({remote_notebook_id:'remote:2'});
});
