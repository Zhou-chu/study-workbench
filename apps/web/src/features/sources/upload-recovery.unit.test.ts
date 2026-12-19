import { expect, it } from 'vitest';
import { sessionCoordinator } from '@study/web-transport';
import { receipt, sourceContext, sourceWorkspace } from '../../test/source-fixtures';
import { createSourceOperations } from './source-operations';

it('continues only proven-unsent captures after suspension, including an explicitly not-dispatched result', async () => {
    const c = sourceContext(), g = sessionCoordinator.current(), store = createSourceOperations(() => {});
    const id = await store.captureUpload('n', new File(['x'], 'x.txt'), c, g);
    const first = store.begin(id, c, g)!;
    store.settle(id, first.operation.token!, { kind: 'not-sent' }, c, g + 1);
    expect(store.get(id)?.operation.state).toBe('idle');
    const next = store.begin(id, c, g + 1)!;
    expect(next.operation.token?.sessionGeneration).toBe(g + 1);
    expect(store.get(id)?.notebookId).toBe('n');
});

it('reconciles an interrupted upload once its matching source version and job appear', async () => {
    const c = sourceContext(), g = sessionCoordinator.current();
    const store = createSourceOperations(() => {});
    const id = await store.captureUpload('n', new File(['notes'], 'notes.txt'), c, g, 's2');
    const started = store.begin(id, c, g)!;
    store.settle(id, started.operation.token!, { kind: 'unknown' }, c, g);
    const check = store.beginCheck(id, c, g)!;
    const workspace = sourceWorkspace();
    expect(store.check(check, workspace, c, g)).toBe(false);
    expect(store.pending('n')).toBe(true);

    workspace.jobs.push({ job_id: 'j2', notebook_id: 'n', operation: 'extract_evidence',
        source_id: 's2', source_version_id: 'v2', idempotency_key: id, state: 'succeeded' });
    expect(store.check(check, workspace, c, g)).toBe(false);
    workspace.sources.push({ source_id: 's2', versions: [
        { source_version_id: 'v2', source_id: 's2', notebook_id: 'n' },
    ] });
    expect(store.check(check, workspace, c, g)).toBe(true);
    expect(store.get(id)).toMatchObject({ operation: { state: 'succeeded' }, receipt, versionIds: ['v2'], jobId: 'j2' });
    expect(store.pending('n')).toBe(false);
    expect(store.hasUnsaved()).toBe(false);
    expect(store.check(check, workspace, c, g)).toBe(false);
    expect(store.begin(id, c, g)).toBeNull();
});

it('retires an in-flight upload without publishing its late receipt', async () => {
    const c = sourceContext(), g = sessionCoordinator.current();
    const store = createSourceOperations(() => {});
    const id = await store.captureUpload('n', new File(['old notes'], 'old.txt'), c, g);
    const started = store.begin(id, c, g)!;
    store.retire(c.epoch);
    store.settle(id, started.operation.token!, { kind: 'upload', receipt }, c, g);
    expect(store.get(id)).toMatchObject({ retired: true, operation: { state: 'unknown' } });
    expect(store.get(id)?.receipt).toBeUndefined();
    expect(store.beginCheck(id, c, g)).toBeNull();
    expect(store.discardUnsent(id)).toBe(false);
});

it('dismisses completed receipts without discarding pending actions', () => {
    const c = sourceContext(), g = sessionCoordinator.current();
    const store = createSourceOperations(() => {});
    const id = store.capture('n', { kind: 'cancel', jobId: 'queued-job' }, c, g);
    const started = store.begin(id, c, g)!;
    store.dismiss(id);
    expect(store.get(id)?.hidden).toBe(false);
    store.settle(id, started.operation.token!, { kind: 'job', jobId: 'queued-job' }, c, g);
    store.dismiss(id);
    expect(store.get(id)).toMatchObject({ jobId: 'queued-job', hidden: true, operation: { state: 'succeeded' } });
    expect(store.hasUnsaved()).toBe(false);
});
