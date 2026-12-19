type State = 'queued' | 'running' | 'waiting_remote' | 'succeeded' | 'failed' | 'needs_reauth' | 'submission_unknown' | 'cancelled_local' | 'unknown';
type Reason = 'not-found' | 'ambiguous' | 'malformed' | 'mismatch' | 'unconfirmed' | 'answer-unavailable';
type Receipt = Readonly<{
    jobId: string;
    turnId: string;
}>;
type AttemptToken = Readonly<{
    notebookId: string;
    operationId: string;
    epoch: number;
    attempt: number;
}>;
type Capture = {
    operationId: string;
    context: {
        epoch: number;
    };
    dto: {
        notebook_id: string;
    };
    bytes: number;
};
type Input = {
    context: {
        ready: boolean;
    };
    request: {
        notebook_id: string;
    };
};
type Operation<C extends Capture> = Readonly<{
    capture: C;
    token: AttemptToken;
    phase: 'posting' | 'not-sent' | 'unknown' | 'bound' | 'complete';
    busy: 'post' | 'check' | null;
    postAttempts: number;
    everPossiblyDispatched: boolean;
    receipt?: Receipt;
    observedState: State;
    reason?: Reason | undefined;
}>;
type PostOutcome = {
    kind: 'not-dispatched';
} | {
    kind: 'unknown';
    reason: 'transport' | 'receipt' | 'conflict' | 'unavailable';
} | ({
    kind: 'bound';
    state: State;
} & Receipt);
type Match = {
    kind: 'unknown';
    reason: Reason;
} | ({
    kind: 'bound';
    state: State;
    reason?: Reason | undefined;
} & Receipt) | ({
    kind: 'complete';
} & Receipt);
type Admission = {
    ok: true;
    token: AttemptToken;
} | {
    ok: false;
    reason: 'busy' | 'unavailable' | 'invalid' | 'capacity' | 'size';
};
type Registry<I extends Input, C extends Capture> = {
    admit(input: I): Admission;
    beginRetry(operationId: string): AttemptToken | null;
    beginCheck(operationId: string): AttemptToken | null;
    settlePost(token: AttemptToken, result: PostOutcome): void;
    settleCheck(token: AttemptToken, result: Match): void;
    abandonNotSent(operationId: string): boolean;
    releaseCompleted(operationId: string): void;
    invalidate(): void;
    getSnapshot(notebookId: string): Operation<C> | null;
    subscribe(listener: () => void): () => void;
};
type Policy<I extends Input, C extends Capture> = {
    createOperationId(): string;
    validInput(input: I): boolean;
    copyCapture(input: I, operationId: string): C;
    canReplayCapturedTurn(capture: C): boolean;
    observedTurnState(value: unknown): State;
    safeReason(reason: Reason): Reason;
    requireNonemptyOperationId: boolean;
    maxPendingNotebooks: number;
    maxCaptureBytes: number;
};
/** Pure, document-owned metadata. No timer, transport, persistence or answer payload. */
export declare function createRegistry<I extends Input, C extends Capture>(policy: Policy<I, C>): Registry<I, C>;
export {};

type Row = Record<string, unknown>;
export declare function record(value: unknown): value is Row;
export declare function text(value: unknown): value is string;
export declare function has(row: Row, field: string): boolean;
export declare function ids(value: unknown): value is string[];
export declare function equalReceipt(a: Receipt, b: Receipt): boolean;
export declare function readReceipt(value: unknown): Receipt | null;
export declare function findTurnParent(jobs: readonly unknown[], options: {
    notebookId: string;
    sessionId: string;
    idempotencyKey: string;
    receipt?: Receipt | undefined;
    invalidProjection?: (row: Row) => boolean;
}): { kind: 'unknown'; reason: 'not-found' | 'ambiguous' | 'malformed' | 'mismatch' }
    | { kind: 'matched'; parent: Row; binding: Receipt };
export declare function sameJson(a: unknown, b: unknown): boolean;
export declare function makeTurnRequestNormalizer(retrievalFields: readonly string[], validRetrievalOptions: (request: Row) => boolean): (value: unknown) => Row | null;
export declare function succeeded(value: Row): boolean;
export declare function validCitations(value: unknown): boolean;

export declare function observedTurnState(value: unknown): State;
export declare function safeTurnReason(value: unknown): Reason;
export declare function validTurnSelection(request: Readonly<{
    notebook_id?: unknown; task?: unknown; engine?: unknown; selection_origin?: unknown; message?: unknown;
    source_version_ids?: unknown; remote_source_ids?: unknown; remote_notebook_id?: unknown;
}>): boolean;
