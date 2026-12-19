import { expect, it } from 'vitest';
import { initialRetrieval, invalidateRetrieval, retrievalObligation, type MaintenanceAttempt, type RetrievalFence } from './retrieval-state';

const fence: RetrievalFence = {
    ownerId: 'reading', mount: 'settings',
    context: { epoch: 1, ready: true, target: { mode: 'legacy_password', apiBase: '/api', protocol: null } },
    generation: 1, selectionRevision: 2, configuration: 'lexical', providerRevision: 1, revision: 0,
};
const attempt: MaintenanceAttempt = {
    id: 'attempt-1', readerKey: 'reader', fence,
    request: { notebookId: 'n', versionId: 'lecture', extractionId: 'e', operation: 'reparse', idempotency_key: 'key' },
    phase: 'acknowledged', observationFailed: false,
    job: { job_id: 'job', state: 'succeeded', fresh_extraction_id: 'new-e', request_hash: 'a'.repeat(64), result: null },
};

it('starts retrieval in lexical mode with no outstanding work', () => {
    const a = initialRetrieval(), b = initialRetrieval();
    expect(a).toMatchObject({ mode: 'lexical', revision: 0, busy: false, error: false, dirty: false, attempts: [], maintenance: [] });
    expect(retrievalObligation(a)).toBeNull();
    expect(a).not.toBe(b);
    expect(Object.isFrozen(a)).toBe(true);
});

it('invalidation advances the revision and resets selection-dependent controls while retaining history', () => {
    const s = { ...initialRetrieval(), revision: 5, mode: 'hybrid' as const, profileId: 'model', documentAck: true, duplicateAck: true, retryChild: 'child', busy: true, busyToken: 'token', maintenance: [attempt] };
    const next = invalidateRetrieval(s);
    expect(next).toMatchObject({ revision: 6, mode: 'hybrid', profileId: 'model', documentAck: false, duplicateAck: false, retryChild: null, busy: false, busyToken: null });
    expect(next.maintenance).toBe(s.maintenance);
    expect(s.revision).toBe(5);
    expect(Object.isFrozen(next)).toBe(true);
});

it.each(['queued', 'running'] as const)('reports outstanding maintenance when the job is %s', state => {
    const job = { ...attempt.job!, state };
    expect(retrievalObligation({ ...initialRetrieval(), maintenance: [{ ...attempt, job }] })).toBe('pending');
});

it.each(['succeeded', 'failed', 'cancelled_local'] as const)('does not report a finished maintenance job as pending: %s', state => {
    const job = { ...attempt.job!, state };
    expect(retrievalObligation({ ...initialRetrieval(), maintenance: [{ ...attempt, job }] })).toBeNull();
});

it('reports an unresolved observation before other pending work', () => {
    const s = initialRetrieval();
    expect(retrievalObligation({ ...s, busy: true })).toBe('pending');
    expect(retrievalObligation({ ...s, busy: true, maintenance: [{ ...attempt, observationFailed: true }] })).toBe('unknown');
    expect(retrievalObligation({ ...s, maintenance: [{ ...attempt, phase: 'pending', job: null }] })).toBe('pending');
    expect(retrievalObligation({ ...s, maintenance: [{ ...attempt, phase: 'not-sent', job: null }] })).toBeNull();
});
