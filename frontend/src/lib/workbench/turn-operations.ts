import { createRegistry } from '@study/turn-core'
import { matchesEmbeddingDisclosure, queryDisclosureIdentityFromRequest, type EmbeddingDisclosure } from './embedding-disclosure'
import type { KnownJobState, TurnRecord, TurnRequest } from '@/lib/types/personal'
import { copyRetrievalOptions, validRetrievalOptions, type TurnContext } from './turn-context'

export const MAX_PENDING_NOTEBOOKS = 8
export const MAX_CAPTURE_BYTES = 1_048_576
export type TurnOwner = Readonly<{ mountId: string; questionRevision?: number; requestGeneration?: number; editor?: Readonly<{ session: number; revision: number }> }>
export type AttemptToken = Readonly<{ notebookId: string; operationId: string; epoch: number; attempt: number }>
/** Availability/model/capability checks belong to the admitting feature; the core revalidates the DTO. */
export type ValidatedTurnCapture = Readonly<{
  sessionId: string; context: TurnContext; owner: TurnOwner
  request: Omit<TurnRequest, 'idempotency_key'>; googleConnectionId?: string; embeddingDisclosure?: EmbeddingDisclosure
}>
export type AdmissionResult = { ok: true; token: AttemptToken } | { ok: false; reason: 'busy' | 'unavailable' | 'invalid' | 'capacity' | 'size' }
export type ObservedTurnState = KnownJobState | 'unknown'
export type UnknownTurnReason = 'not-found' | 'ambiguous' | 'malformed' | 'mismatch' | 'unconfirmed' | 'answer-unavailable'
export type TurnReceipt = Readonly<{ jobId: string; turnId: string }>
export type SafePostOutcome = { kind: 'not-dispatched' } |
  { kind: 'unknown'; reason: 'transport' | 'receipt' | 'conflict' | 'unavailable' } |
  { kind: 'bound'; jobId: string; turnId: string; state: ObservedTurnState; dispatchUnknown: boolean }
export type TurnMatch = { kind: 'unknown'; reason: UnknownTurnReason } |
  { kind: 'bound'; jobId: string; turnId: string; state: ObservedTurnState; reason?: UnknownTurnReason } |
  { kind: 'complete'; jobId: string; turnId: string; turn: TurnRecord }
export type TurnCapture = Readonly<{
  operationId: string; sessionId: string; context: TurnContext; owner: TurnOwner
  dto: Readonly<TurnRequest>; bytes: number; googleConnectionId?: string; embeddingDisclosure?: EmbeddingDisclosure
}>
export type TurnOperation = Readonly<{
  capture: TurnCapture; token: AttemptToken; phase: 'posting' | 'not-sent' | 'unknown' | 'bound' | 'complete'
  busy: 'post' | 'check' | null; postAttempts: number; everPossiblyDispatched: boolean
  receipt?: TurnReceipt; observedState: ObservedTurnState; reason?: UnknownTurnReason
}>
export interface TurnRegistry {
  admit(input: ValidatedTurnCapture): AdmissionResult
  beginRetry(operationId: string): AttemptToken | null
  beginCheck(operationId: string): AttemptToken | null
  settlePost(token: AttemptToken, result: SafePostOutcome): void
  settleCheck(token: AttemptToken, result: TurnMatch): void
  abandonNotSent(operationId: string): boolean
  releaseCompleted(operationId: string): void
  invalidate(): void
  getSnapshot(notebookId: string): TurnOperation | null
  subscribe(listener: () => void): () => void
}
const states = new Set<ObservedTurnState>(['queued', 'running', 'waiting_remote', 'succeeded', 'failed', 'needs_reauth', 'submission_unknown', 'cancelled_local'])
export function observedTurnState(value: unknown): ObservedTurnState {
  return typeof value === 'string' && states.has(value as ObservedTurnState) ? value as ObservedTurnState : 'unknown'
}
const reasons = new Set<UnknownTurnReason>(['not-found', 'ambiguous', 'malformed', 'mismatch', 'unconfirmed', 'answer-unavailable'])
const safeReason = (reason: UnknownTurnReason): UnknownTurnReason => reasons.has(reason) ? reason : 'malformed'
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const revision = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
function validInput(input: ValidatedTurnCapture): boolean {
  if (!input || !nonempty(input.sessionId) || !input.owner || !nonempty(input.owner.mountId)) return false
  const { owner, context, request } = input
  if (owner.requestGeneration !== undefined && !revision(owner.requestGeneration)) return false
  if (owner.questionRevision !== undefined && !revision(owner.questionRevision)) return false
  if (owner.editor !== undefined && (!owner.editor || !revision(owner.editor.session) || !revision(owner.editor.revision))) return false
  if (input.googleConnectionId !== undefined && !nonempty(input.googleConnectionId)) return false
  if (!context || !revision(context.epoch) || typeof context.ready !== 'boolean' || !context.target) return false
  const target = context.target
  if (!['legacy_password', 'device_sessions'].includes(target.mode) || !nonempty(target.apiBase) || !(target.protocol === null || nonempty(target.protocol))) return false
  try {
    const url = new URL(target.apiBase)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return false
  } catch { return false }
  if (!request || !validRetrievalOptions(request) || !nonempty(request.notebook_id) || !['question', 'outline'].includes(request.task) || !['independent', 'notebooklm'].includes(request.engine)) return false
  if (!['local', 'remote'].includes(request.selection_origin) || !nonempty(request.message) || [...request.message].length > 50_000) return false
  if (![request.source_version_ids, request.remote_source_ids].every(ids => Array.isArray(ids) && ids.length <= 20 && Array.from(ids).every(nonempty))) return false
  if (request.remote_notebook_id !== undefined && request.remote_notebook_id !== null && !nonempty(request.remote_notebook_id)) return false
  if (request.selection_origin === 'local' ? !request.source_version_ids.length || !!request.remote_source_ids.length : !request.remote_source_ids.length || !!request.source_version_ids.length) return false
  if (request.engine === 'independent' && request.selection_origin !== 'local') return false
  if (request.retrieval_mode === 'hybrid' && !matchesEmbeddingDisclosure(input.embeddingDisclosure, queryDisclosureIdentityFromRequest(request))) return false
  if (request.retrieval_mode === 'hybrid' && (request.engine !== 'independent' || request.selection_origin !== 'local' || request.task !== 'question')) return false
  return request.engine !== 'notebooklm' || nonempty(request.remote_notebook_id)
}
function copyCapture(input: ValidatedTurnCapture, operationId: string): TurnCapture {
  const request = input.request
  const dto: TurnRequest = {
    task: request.task, notebook_id: request.notebook_id, engine: request.engine, selection_origin: request.selection_origin,
    source_version_ids: [...request.source_version_ids], remote_source_ids: [...request.remote_source_ids],
    ...(request.remote_notebook_id !== undefined ? { remote_notebook_id: request.remote_notebook_id } : {}),
    message: request.message, idempotency_key: operationId, ...copyRetrievalOptions(request),
  }
  Object.freeze(dto.source_version_ids); Object.freeze(dto.remote_source_ids); Object.freeze(dto)
  const { epoch, ready, target } = input.context
  const context = Object.freeze({ epoch, ready, target: Object.freeze({ mode: target.mode, apiBase: target.apiBase, protocol: target.protocol }) })
  const owner = Object.freeze({
    mountId: input.owner.mountId,
    ...(input.owner.requestGeneration !== undefined ? { requestGeneration: input.owner.requestGeneration } : {}),
    ...(input.owner.questionRevision !== undefined ? { questionRevision: input.owner.questionRevision } : {}),
    ...(input.owner.editor ? { editor: Object.freeze({ session: input.owner.editor.session, revision: input.owner.editor.revision }) } : {}),
  })
  return Object.freeze({ operationId, sessionId: input.sessionId, context, owner, dto,
    bytes: new TextEncoder().encode(JSON.stringify(dto)).byteLength + (request.retrieval_mode === 'hybrid' && input.embeddingDisclosure ? new TextEncoder().encode(JSON.stringify(input.embeddingDisclosure)).byteLength : 0),
    ...(request.retrieval_mode === 'hybrid' && input.embeddingDisclosure ? { embeddingDisclosure: input.embeddingDisclosure } : {}),
    ...(input.googleConnectionId !== undefined ? { googleConnectionId: input.googleConnectionId } : {}),
  })
}

export function canReplayCapturedTurn(capture: Pick<TurnCapture, 'dto' | 'embeddingDisclosure'>): boolean {
  return validRetrievalOptions(capture.dto) && (capture.dto.retrieval_mode !== 'hybrid' || matchesEmbeddingDisclosure(capture.embeddingDisclosure, queryDisclosureIdentityFromRequest(capture.dto)))
}

export function createTurnRegistry(): TurnRegistry {
  return createRegistry<ValidatedTurnCapture, TurnCapture>({
    createOperationId: () => crypto.randomUUID(), validInput, copyCapture, canReplayCapturedTurn,
    observedTurnState, safeReason, requireNonemptyOperationId: false,
    maxPendingNotebooks: MAX_PENDING_NOTEBOOKS, maxCaptureBytes: MAX_CAPTURE_BYTES,
  })
}
