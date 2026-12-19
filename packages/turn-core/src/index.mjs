const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
/** Pure, document-owned metadata. No timer, transport, persistence or answer payload. */
export function createRegistry(policy) {
    const { createOperationId, validInput, copyCapture, canReplayCapturedTurn, observedTurnState, safeReason, requireNonemptyOperationId, maxPendingNotebooks, maxCaptureBytes } = policy;
    const operations = new Map();
    const listeners = new Set();
    let bytes = 0;
    const notify = () => listeners.forEach(listener => listener());
    const find = (operationId) => [...operations.values()].find(operation => operation.capture.operationId === operationId);
    const save = (operation) => { operations.set(operation.capture.dto.notebook_id, Object.freeze(operation)); notify(); };
    const remove = (operation) => { operations.delete(operation.capture.dto.notebook_id); bytes -= operation.capture.bytes; notify(); };
    const current = (token, busy) => {
        const operation = operations.get(token.notebookId);
        return operation && operation.busy === busy && operation.token.operationId === token.operationId &&
            operation.capture.context.epoch === token.epoch && operation.token.attempt === token.attempt ? operation : null;
    };
    const canAbandon = (operation) => operation.postAttempts === 1 && !operation.everPossiblyDispatched && !operation.receipt && operation.phase === 'not-sent';
    const begin = (operationId, busy) => {
        const operation = find(operationId);
        if (!operation || operation.busy || operation.phase === 'complete' || (busy === 'post' && (operation.receipt || !canReplayCapturedTurn(operation.capture))))
            return null;
        const token = Object.freeze({ ...operation.token, attempt: operation.token.attempt + 1 });
        save({ ...operation, token, busy, phase: busy === 'post' ? 'posting' : operation.phase, postAttempts: operation.postAttempts + (busy === 'post' ? 1 : 0), reason: undefined });
        return token;
    };
    const bind = (operation, result, state, complete, reason) => {
        if (!nonempty(result.jobId) || !nonempty(result.turnId)) {
            save({ ...operation, busy: null, phase: 'unknown', observedState: 'unknown', everPossiblyDispatched: true, reason: 'malformed' });
        }
        else if (operation.receipt && (operation.receipt.jobId !== result.jobId || operation.receipt.turnId !== result.turnId)) {
            save({ ...operation, busy: null, phase: 'unknown', observedState: 'unknown', everPossiblyDispatched: true, reason: 'mismatch' });
        }
        else {
            save({ ...operation, busy: null, phase: complete ? 'complete' : 'bound', observedState: state, everPossiblyDispatched: true,
                receipt: Object.freeze({ jobId: result.jobId, turnId: result.turnId }), reason });
        }
    };
    return {
        admit(input) {
            if (!validInput(input))
                return { ok: false, reason: 'invalid' };
            if (!input.context.ready)
                return { ok: false, reason: 'unavailable' };
            if (operations.has(input.request.notebook_id))
                return { ok: false, reason: 'busy' };
            if (operations.size >= maxPendingNotebooks)
                return { ok: false, reason: 'capacity' };
            let operationId;
            try {
                operationId = createOperationId();
            }
            catch {
                return { ok: false, reason: 'unavailable' };
            }
            if ((requireNonemptyOperationId && !nonempty(operationId)) || find(operationId))
                return { ok: false, reason: 'unavailable' };
            const capture = copyCapture(input, operationId);
            if (capture.bytes + bytes > maxCaptureBytes)
                return { ok: false, reason: 'size' };
            const token = Object.freeze({ notebookId: capture.dto.notebook_id, operationId, epoch: capture.context.epoch, attempt: 1 });
            bytes += capture.bytes;
            save({ capture, token, phase: 'posting', busy: 'post', postAttempts: 1, everPossiblyDispatched: false, observedState: 'unknown' });
            return { ok: true, token };
        },
        beginRetry: operationId => begin(operationId, 'post'),
        beginCheck: operationId => begin(operationId, 'check'),
        settlePost(token, result) {
            const operation = current(token, 'post');
            if (!operation)
                return;
            if (result.kind === 'bound') {
                bind(operation, result, observedTurnState(result.state), false);
                return;
            }
            const unsent = result.kind === 'not-dispatched';
            save({ ...operation, busy: null, phase: unsent && operation.postAttempts === 1 && !operation.everPossiblyDispatched && !operation.receipt ? 'not-sent' : 'unknown',
                everPossiblyDispatched: operation.everPossiblyDispatched || !unsent, observedState: 'unknown',
                reason: result.kind === 'unknown' ? (result.reason === 'conflict' ? 'mismatch' : result.reason === 'receipt' ? 'malformed' : 'unconfirmed') : undefined });
        },
        settleCheck(token, result) {
            const operation = current(token, 'check');
            if (!operation)
                return;
            if (result.kind !== 'unknown') {
                bind(operation, result, result.kind === 'complete' ? 'succeeded' : observedTurnState(result.state), result.kind === 'complete', result.kind === 'bound' && result.reason !== undefined ? safeReason(result.reason) : undefined);
                return;
            }
            save({ ...operation, busy: null, phase: canAbandon(operation) ? 'not-sent' : 'unknown', observedState: 'unknown', reason: safeReason(result.reason) });
        },
        abandonNotSent(operationId) {
            const operation = find(operationId);
            if (!operation || operation.busy || !canAbandon(operation))
                return false;
            remove(operation);
            return true;
        },
        releaseCompleted(operationId) { const operation = find(operationId); if (operation?.phase === 'complete' && !operation.busy)
            remove(operation); },
        invalidate() { if (!operations.size)
            return; operations.clear(); bytes = 0; notify(); },
        getSnapshot: notebookId => operations.get(notebookId) ?? null,
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}

// Shared, read-only validation; format-specific scope and receipt policies live in the adapters.
export const record = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
export const text = (value) => typeof value === 'string' && value.trim().length > 0
export const has = (row, field) => Object.prototype.hasOwnProperty.call(row, field)
export const ids = (value) => Array.isArray(value) && Array.from(value).every(text)
const nullableText = (value) => value === null || typeof value === 'string'

const observedStates = new Set(['queued', 'running', 'waiting_remote', 'succeeded', 'failed', 'needs_reauth', 'submission_unknown', 'cancelled_local'])
const checkReasons = new Set(['not-found', 'ambiguous', 'malformed', 'mismatch', 'unconfirmed', 'answer-unavailable'])
export const observedTurnState = value => observedStates.has(value) ? value : 'unknown'
export const safeTurnReason = reason => checkReasons.has(reason) ? reason : 'malformed'

/** Source selection at admission, independent of either UI's retrieval and target policy. */
export function validTurnSelection(request) {
  if (!text(request.notebook_id) || !['question', 'outline'].includes(request.task) || !['independent', 'notebooklm'].includes(request.engine)) return false
  if (!['local', 'remote'].includes(request.selection_origin) || !text(request.message) || [...request.message].length > 50_000) return false
  const { source_version_ids: local, remote_source_ids: remote, remote_notebook_id: remoteNotebook } = request
  if (!ids(local) || local.length > 20 || !ids(remote) || remote.length > 20) return false
  if (remoteNotebook !== undefined && remoteNotebook !== null && !text(remoteNotebook)) return false
  if (request.selection_origin === 'local' ? !local.length || !!remote.length : !remote.length || !!local.length) return false
  if (request.engine === 'independent' && request.selection_origin !== 'local') return false
  return request.engine !== 'notebooklm' || text(remoteNotebook)
}

export const equalReceipt = (a, b) => a.jobId === b.jobId && a.turnId === b.turnId
export function readReceipt(value) {
  if (!record(value) || Object.keys(value).length !== 4 || value.dispatch_ack !== 'unknown' || value.retry_safe !== false || !text(value.job_id) || !text(value.turn_id)) return null
  return { jobId: value.job_id, turnId: value.turn_id }
}

/** Identify exactly one live chat parent. Does not parse API-specific payloads. */
export function findTurnParent(jobs, { notebookId, sessionId, idempotencyKey, receipt, invalidProjection }) {
  const unknown = reason => ({ kind: 'unknown', reason })
  const parents = []
  for (const job of jobs) {
    if (!record(job) || invalidProjection?.(job)) return unknown('malformed')
    const snapshot = record(job.request_snapshot) ? job.request_snapshot : null
    const knownId = !!receipt && (job.job_id === receipt.jobId || job.turn_id === receipt.turnId)
    if (job.operation === 'ask') {
      if (receipt && job.job_id === receipt.jobId) return unknown('mismatch')
      continue
    }
    const candidate = knownId || job.idempotency_key === idempotencyKey || snapshot?.idempotency_key === idempotencyKey ||
      (job.operation === 'chat' && !text(job.idempotency_key) && !text(snapshot?.idempotency_key))
    if (!candidate) continue
    if ((has(job, 'restored_history') && typeof job.restored_history !== 'boolean') || (has(job, 'replay_allowed') && typeof job.replay_allowed !== 'boolean')) return unknown('malformed')
    if (job.restored_history === true || job.replay_allowed === false) continue
    if (job.operation !== 'chat') return unknown('malformed')
    parents.push(job)
  }
  if (!parents.length) return unknown('not-found')
  if (parents.length !== 1) return unknown('ambiguous')
  const parent = parents[0]
  if (!text(parent.job_id) || !text(parent.turn_id) || !text(parent.notebook_id) || !text(parent.chat_session_id) || !text(parent.idempotency_key)) return unknown('malformed')
  const binding = { jobId: parent.job_id, turnId: parent.turn_id }
  if (parent.notebook_id !== notebookId || parent.chat_session_id !== sessionId || parent.idempotency_key !== idempotencyKey || (receipt && !equalReceipt(receipt, binding))) return unknown('mismatch')
  // The first match discovers IDs even without a POST receipt. A different-key
  // row colliding with those IDs is not provably unrelated and cannot be filtered
  // away merely because it did not participate in the initial key lookup.
  for (const row of jobs) {
    if (row === parent || !record(row) || (row.job_id !== binding.jobId && row.turn_id !== binding.turnId)) continue
    if ((has(row, 'restored_history') && typeof row.restored_history !== 'boolean') || (has(row, 'replay_allowed') && typeof row.replay_allowed !== 'boolean')) return unknown('malformed')
    if (row.restored_history === true || row.replay_allowed === false) continue
    if (row.operation === 'ask' && row.job_id !== binding.jobId) continue
    return unknown('ambiguous')
  }
  return { kind: 'matched', parent, binding }
}

/** Compare JSON content; object key order is irrelevant, array order is not. */
export function sameJson(a, b) {
  if (a === b && (a === null || ['string', 'boolean'].includes(typeof a) || (typeof a === 'number' && Number.isFinite(a)))) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => sameJson(value, b[index]))
  if (!record(a) || !record(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => has(b, key) && sameJson(a[key], b[key]))
}

export function makeTurnRequestNormalizer(retrievalFields, validRetrievalOptions) {
  const requestFields = new Set(['notebook_id', 'engine', 'message', 'selection_origin', 'source_version_ids', 'remote_notebook_id', 'remote_source_ids', 'idempotency_key', 'model_id', 'task', ...retrievalFields])
  return function normalizedRequest(value) {
    if (!record(value) || Object.keys(value).some(key => !requestFields.has(key))) return null
    // These are the defaults in api.routers.evidence.TurnRequest, not hash logic.
    const request = { selection_origin: 'local', source_version_ids: [], remote_notebook_id: null, remote_source_ids: [], model_id: null, task: 'question', ...value }
    if (!validRetrievalOptions(request)) return null
    if (!text(request.notebook_id) || !['independent', 'notebooklm'].includes(request.engine) || !text(request.message) || [...request.message].length > 50_000) return null
    if (!text(request.idempotency_key) || [...request.idempotency_key].length > 200 || !['question', 'outline'].includes(request.task) || !['local', 'remote'].includes(request.selection_origin)) return null
    if (!ids(request.source_version_ids) || request.source_version_ids.length > 20 || !ids(request.remote_source_ids) || request.remote_source_ids.length > 20 || !nullableText(request.remote_notebook_id) || !nullableText(request.model_id)) return null
    return request
  }
}

export function succeeded(value) {
  return value.status === 'succeeded' && (!has(value, 'state') || value.state === 'succeeded') &&
    (!has(value, 'generation_status') || value.generation_status === 'succeeded')
}

export function validCitations(value) {
  return Array.isArray(value) && value.every(citation => {
    if (!record(citation) || !text(citation.citation_id) || !['local_evidence', 'remote_text_snapshot', 'remote_unmapped', 'derived_snapshot'].includes(citation.kind) || typeof citation.quote !== 'string' || !text(citation.reference_validity)) return false
    if (![citation.source_version_id, citation.evidence_id, citation.source_title].every(nullableText)) return false
    // Retained nullable metadata is not proof of independent corroboration.
    if (has(citation, 'independent_support') && citation.independent_support !== null && typeof citation.independent_support !== 'boolean') return false
    if (has(citation, 'remote_reference') && citation.remote_reference !== null && !record(citation.remote_reference)) return false
    if (has(citation, 'locator') && citation.locator !== null) {
      const locator = citation.locator
      if (!record(locator)) return false
      if (['page_index', 'start_offset', 'end_offset'].some(key => has(locator, key) && locator[key] !== null && (!Number.isSafeInteger(locator[key]) || locator[key] < 0))) return false
      if (['page_label', 'block_id'].some(key => has(locator, key) && !nullableText(locator[key]))) return false
      if (has(locator, 'bbox') && locator.bbox !== null && (!Array.isArray(locator.bbox) || !locator.bbox.every(number => typeof number === 'number' && Number.isFinite(number)))) return false
    }
    return true
  })
}
