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
