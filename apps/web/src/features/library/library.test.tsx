import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { libraryServer, renderLibrary } from '../../test/library-harness';
import { legacySource, sourceDetail } from '../../test/library-fixtures';
import { json } from '../../test/notebook-fixtures';
const detailPath = '/sources/' + encodeURIComponent(legacySource.id);
it('library.list / route.library retain a versionless real source and open its full-ID content without selecting evidence', async () => {
    const requests = libraryServer();
    const h = await renderLibrary();
    fireEvent.click(await screen.findByRole('link', { name: 'Historical paper' }));
    expect(await screen.findByText('Original source body')).toBeVisible();
    expect(screen.getByText('No locatable evidence version')).toBeVisible();
    expect(h.router.state.location.pathname).toBe(detailPath);
    expect(requests.some(r => r.method !== 'GET' && r.method !== 'HEAD')).toBe(false);
});
it('library sort controls send all six fields, reverse direction and explicitly load the next page', async () => {
    const requests = libraryServer(r => new URL(r.url).pathname === '/api/sources' && r.method === 'GET' ? json(Array.from({ length: 30 }, (_, i) => ({ ...legacySource, id: 'source:' + i, title: 'Paper ' + i }))) : undefined);
    await renderLibrary();
    await screen.findByRole('link', { name: 'Paper 0' });
    for (const value of ['type', 'title', 'created', 'updated', 'insights_count', 'embedded']) {
        fireEvent.change(screen.getByLabelText('Sort sources'), { target: { value } });
        await waitFor(() => expect(requests.at(-1)?.url).toContain('sort_by=' + value));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Reverse sort' }));
    await waitFor(() => expect(requests.at(-1)?.url).toContain('sort_order=asc'));
    fireEvent.click(screen.getByRole('button', { name: 'Load more sources' }));
    await waitFor(() => expect(requests.at(-1)?.url).toContain('offset=30'));
});
it('source.view_details / rename preserves narrow title/topics PUT and a read-only body', async () => {
    const requests = libraryServer(async (r) => r.method === 'PUT' ? json({ ...sourceDetail, ...await r.clone().json() }) : undefined);
    await renderLibrary(detailPath);
    await screen.findByText('Original source body');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Details' }));
    fireEvent.change(screen.getByLabelText('Source title'), { target: { value: 'Updated paper' } });
    fireEvent.change(screen.getByLabelText('Topics'), { target: { value: 'one, two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save source details' }));
    await waitFor(() => expect(requests.filter(r => r.method === 'PUT')).toHaveLength(1));
    expect(await requests.find(r => r.method === 'PUT')!.clone().json()).toEqual({ title: 'Updated paper', topics: ['one', 'two'] });
    expect(screen.queryByLabelText('Source body')).not.toBeInTheDocument();
});
it('classic.import submits text with explicit options through real multipart, never personal upload', async () => {
    const requests = libraryServer(r => r.method === 'POST' && new URL(r.url).pathname === '/api/sources' ? json({ ...sourceDetail, id: 'source:new', status: 'queued', command_id: 'command:new' }) : undefined);
    await renderLibrary();
    fireEvent.click(await screen.findByRole('button', { name: 'Add Source' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enter Text' }));
    fireEvent.change(screen.getByLabelText('Source text'), { target: { value: 'My retained text' } });
    fireEvent.change(screen.getByLabelText('Import title'), { target: { value: 'Text title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByLabelText('Synthetic notebook');
    fireEvent.click(screen.getByLabelText('Synthetic notebook'));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByLabelText('Summary');
    fireEvent.click(screen.getByLabelText('Summary'));
    fireEvent.click(screen.getByLabelText('Embed Content'));
    fireEvent.click(screen.getByRole('button', { name: 'Import sources' }));
    await waitFor(() => expect(requests.filter(r => r.method === 'POST')).toHaveLength(1));
    const body = await requests.find(r => r.method === 'POST')!.clone().formData();
    expect(Object.fromEntries(body.entries())).toMatchObject({ type: 'text', content: 'My retained text', title: 'Text title', notebooks: '["n"]', transformations: '["transformation:summary"]', embed: 'true', delete_source: 'false', async_processing: 'true' });
    expect(await screen.findByText('Source accepted; processing may continue')).toBeVisible();
});
it('insights list/open/generate waits for exact command rather than claiming 202 completion', async () => {
    const requests = libraryServer(r => r.method === 'POST' && r.url.endsWith('/insights') ? json({ status: 'pending', message: 'Started', source_id: legacySource.id, transformation_id: 'transformation:summary', command_id: 'command:insight' }, 202) : r.url.includes('/commands/jobs/') ? json({ job_id: 'command:insight', status: 'running' }) : undefined);
    await renderLibrary(detailPath);
    await screen.findByText('Original source body');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Insights' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Summary' }));
    expect(await screen.findByText('Preserved insight')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Transformation'), { target: { value: 'transformation:summary' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate New Insight' }));
    await waitFor(() => expect(requests.some(r => r.url.includes('/commands/jobs/command%3Ainsight'))).toBe(true));
    expect(screen.getByText('Processing')).toBeVisible();
    expect(requests.filter(r => r.method === 'POST')).toHaveLength(1);
});
it('source delete requires exact confirmation and is different from unlink', async () => {
    const requests = libraryServer(r => r.method === 'DELETE' ? json({ message: 'Deleted' }) : undefined);
    await renderLibrary(detailPath);
    await screen.findByText('Original source body');
    fireEvent.click(screen.getByRole('button', { name: 'Delete Source' }));
    expect(requests.some(r => r.method === 'DELETE')).toBe(false);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(requests.filter(r => r.method === 'DELETE')).toHaveLength(1));
    expect(new URL(requests.find(r => r.method === 'DELETE')!.url).pathname).toBe('/api/sources/source%3Aalpha%3Afull');
});
it('common shell toggles sidebar/mobile/palette and dispatches only real destinations', async () => {
    libraryServer();
    const h = await renderLibrary();
    await screen.findByRole('link', { name: 'Historical paper' });
    fireEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }));
    expect(screen.getByRole('button', { name: 'Toggle sidebar' })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close navigation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    expect(within(screen.getByRole('dialog')).queryByText('Ask')).not.toBeInTheDocument();
    fireEvent.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'Synthetic notebook' }));
    await waitFor(() => expect(h.router.state.location.pathname).toBe('/notebooks/n'));
});
it('notebook classic sources stay visible without evidence versions and unlink only from their real parent', async () => {
    const requests = libraryServer(r => r.method === 'DELETE' ? json({ message: 'Unlinked' }) : undefined);
    await renderLibrary('/notebooks/n');
    const section = await screen.findByRole('region', { name: 'Classic sources' });
    expect(await within(section).findByRole('link', { name: 'Historical paper' })).toBeVisible();
    fireEvent.click(within(section).getByRole('button', { name: 'Remove from Notebook' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(requests.filter(r => r.method === 'DELETE')).toHaveLength(1));
    expect(new URL(requests.find(r => r.method === 'DELETE')!.url).pathname).toBe('/api/notebooks/n/sources/source%3Aalpha%3Afull');
});
it('source associations cancel without writes and apply only explicit notebook deltas', async () => {
    const requests = libraryServer();
    await renderLibrary(detailPath);
    await screen.findByText('Original source body');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Details' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit notebook associations' }));
    fireEvent.click(await screen.findByLabelText('Synthetic notebook'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel association edit' }));
    expect(requests.filter(r => r.method === 'DELETE' || r.method === 'POST')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Edit notebook associations' }));
    expect(await screen.findByLabelText('Synthetic notebook')).toBeChecked();
    fireEvent.click(screen.getByLabelText('Synthetic notebook'));
    fireEvent.click(screen.getByRole('button', { name: 'Save associations' }));
    await waitFor(() => expect(requests.some(r => r.method === 'DELETE' && r.url.includes('/notebooks/n/sources/'))).toBe(true));
});
it('notebooks.open_recent_source routes into actual detail', async () => {
    libraryServer();
    const h = await renderLibrary('/notebooks');
    fireEvent.click(await screen.findByRole('link', { name: /Historical paper/ }));
    await waitFor(() => expect(h.router.state.location.pathname).toBe(detailPath));
    expect(await screen.findByText('Original source body')).toBeVisible();
    await act(async () => { });
});
import { readTurnContext, sessionCoordinator } from '@study/web-transport';
it('B3 inspector observes retained pending/unknown creation without opening an editable form or resending', async () => {
    const requests = libraryServer();
    const h = await renderLibrary('/notebooks');
    const drafts = h.workbench.drafts;
    let id!: ReturnType<typeof drafts.openNotebookCreation>;
    await act(async () => { id = drafts.openNotebookCreation(readTurnContext()!); drafts.editNotebookCreation(id!, { name: 'Still creating', description: 'Retained input' }); drafts.beginNotebookCreation(id!, readTurnContext()); });
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect retained notebook creations' }));
    expect(within(screen.getByRole('dialog')).getByText('Still creating')).toBeVisible();
    expect(within(screen.getByRole('dialog')).queryByRole('textbox')).not.toBeInTheDocument();
    expect(drafts.get(id!)?.creation?.status).toBe('pending');
    expect(requests.filter(r => r.method === 'POST')).toHaveLength(0);
    await act(async () => drafts.settleNotebookCreation(id!, 'unknown', readTurnContext()));
    expect(drafts.beginNotebookCreation(id!, readTurnContext())).toBeNull();
    expect(within(screen.getByRole('dialog')).getByText('Retained input')).toBeVisible();
    void sessionCoordinator;
});

it('keeps the source open when a delete response does not confirm the change', async () => {
    const requests = libraryServer(r => r.method === 'DELETE' ? json(null) : undefined);
    const h = await renderLibrary(detailPath);
    await screen.findByText('Original source body');
    fireEvent.click(screen.getByRole('button', { name: 'Delete Source' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Confirm' }));
    expect(await dialog.findByText(/Work may already be running/)).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    expect(h.router.state.location.pathname).toBe(detailPath);
    expect(requests.filter(r => r.method === 'DELETE')).toHaveLength(1);
});
