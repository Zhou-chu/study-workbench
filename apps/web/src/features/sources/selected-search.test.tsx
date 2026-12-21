import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import { sourceContext, sourceWorkspace, selection } from '../../test/source-fixtures';
import { sourceServer, renderSourceFeature } from '../../test/source-harness';
import { json } from '../../test/notebook-fixtures';
import { SelectedSourceSearch } from './SelectedSourceSearch';
beforeEach(sourceContext);
it('searches only the explicit captured local scope, keeps reading separate, and preserves retrieval metadata', async () => { const reads: unknown[] = []; const requests = sourceServer(() => json({ hits: [{ evidence_id: 'e', source_version_id: 'v-old', quote: 'Synthetic quote', locator: { page_index: 2 } }], retrieval: { requested_method: 'lexical', retrieval_method: 'lexical', fallback_reason: null, indexed_version_count: 0, selected_version_count: 1 } })); await renderSourceFeature(<SelectedSourceSearch notebookId="n" selection={selection} workspace={sourceWorkspace()} disabled={false} onRead={i => reads.push(i)}/>); const input = screen.getByLabelText('Search selected local sources'); fireEvent.change(input, { target: { value: 'term' } }); expect(requests.filter(r => r.method === 'POST')).toHaveLength(0); fireEvent.click(screen.getByRole('button', { name: 'Search extracted text' })); await screen.findByText('Synthetic quote'); const request = requests.find(r => r.method === 'POST')!; expect(await request.clone().json()).toEqual({ notebook_id: 'n', query: 'term', source_version_ids: ['v-old'], retrieval_mode: 'lexical' }); fireEvent.click(screen.getByRole('button', { name: 'Read 1' })); expect(reads).toEqual([{ source_version_id: 'v-old', evidence_id: 'e', page_index: 2 }]); expect(requests.some(r => r.method === 'PATCH')).toBe(false); expect(screen.getByText('Lexical only')).toBeVisible(); });
it('does not dispatch during IME composition and retires an old query after A to B to A', async () => { let finish!: (r: Response) => void; const requests = sourceServer(() => new Promise(resolve => { finish = resolve; })); await renderSourceFeature(<SelectedSourceSearch notebookId="n" selection={selection} workspace={sourceWorkspace()} disabled={false} onRead={() => { }}/>); const input = screen.getByLabelText('Search selected local sources'); fireEvent.compositionStart(input); fireEvent.change(input, { target: { value: 'A' } }); fireEvent.submit(input.closest('form')!); expect(requests.some(r => r.method === 'POST')).toBe(false); fireEvent.compositionEnd(input); fireEvent.click(screen.getByRole('button', { name: 'Search extracted text' })); await waitFor(() => expect(requests.some(r => r.method === 'POST')).toBe(true)); fireEvent.change(input, { target: { value: 'B' } }); fireEvent.change(input, { target: { value: 'A' } }); await act(async () => finish(json({ hits: [{ evidence_id: 'e', source_version_id: 'v-old', quote: 'obsolete', locator: {} }] }))); expect(screen.queryByText('obsolete')).not.toBeInTheDocument(); });

it('describes a known lexical fallback without exposing a protocol code',async()=>{sourceServer(()=>json({hits:[],retrieval:{requested_method:'hybrid',retrieval_method:'lexical_fallback',fallback_reason:'FEATURE_DISABLED',indexed_version_count:0,selected_version_count:1}}));await renderSourceFeature(<SelectedSourceSearch notebookId="n" selection={selection} workspace={sourceWorkspace()} disabled={false} onRead={()=>{}}/>);fireEvent.change(screen.getByLabelText('Search selected local sources'),{target:{value:'term'}});fireEvent.click(screen.getByRole('button',{name:'Search extracted text'}));expect(await screen.findByText(/Hybrid processing is disabled by the server/)).toBeVisible();expect(screen.queryByText(/FEATURE_DISABLED/)).not.toBeInTheDocument();});

it('lets an edited search run before the old request finishes and never replaces the new result', async () => {
    let finishOld!: (r: Response) => void;
    const requests = sourceServer(async request => {
        const { query } = await request.clone().json();
        if (query === 'old query') return new Promise(resolve => { finishOld = resolve; });
        return json({ hits: [{ evidence_id: 'new', source_version_id: 'v-old', quote: 'New result' }] });
    });
    await renderSourceFeature(<SelectedSourceSearch notebookId="n" selection={selection} workspace={sourceWorkspace()} disabled={false} onRead={() => {}}/>);
    const input = screen.getByLabelText('Search selected local sources');
    const submit = screen.getByRole('button', { name: 'Search extracted text' });
    fireEvent.change(input, { target: { value: 'old query' } });
    fireEvent.click(submit);
    await waitFor(() => expect(finishOld).toBeTypeOf('function'));
    const previous = requests.find(r => r.method === 'POST')!;
    fireEvent.change(input, { target: { value: 'new query' } });
    expect(submit).toBeEnabled();
    expect(previous.signal.aborted).toBe(true);
    fireEvent.click(submit);
    expect(await screen.findByText('New result')).toBeVisible();
    await act(async () => finishOld(json({ hits: [{ evidence_id: 'old', source_version_id: 'v-old', quote: 'Old result' }] })));
    expect(screen.queryByText('Old result')).not.toBeInTheDocument();
    expect(screen.getByText('New result')).toBeVisible();
});
