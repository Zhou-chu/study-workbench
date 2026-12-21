/** Safe reads may omit Origin; any supplied origin/site must be acceptable.
 * This examines no Cookie or Authorization and grants no session authority. */
export function isAllowedWebRead(headers: Headers, publicOrigin: string | null): boolean {
  const origin = headers.get('origin')
  const site = headers.get('sec-fetch-site')
  return (origin === null || origin === publicOrigin)
    && (site === null || ['none', 'same-origin', 'same-site'].includes(site))
}

export type RouteKind = 'json' | 'multipart' | 'sse' | 'download' | 'auth' | 'public'
export type RouteHeaderClass = RouteKind
export interface RoutePolicy {
  readonly method: string
  readonly template: string
  readonly kind: RouteKind
  readonly headerClass: RouteHeaderClass
}

// Reviewed against contracts/v1/openapi.json and current browser API consumers.
// This is a static allowlist, never generated/expanded at runtime from the schema.
// /commands/registry/debug and other unconsumed operations remain excluded.
// modelsApi.get has no GET /models/{id} backend contract and is deliberately denied.
// HEAD is explicit only for the existing source download contract. OPTIONS never
// dispatches upstream; the common handler must answer/reject it locally.
const routeDefinitions: ReadonlyArray<readonly [string, string, RouteKind?]> = [
  ['GET', '/api/config', 'public'], ['GET', '/api/auth/status', 'public'],
  ['GET POST DELETE', '/api/auth/sessions', 'auth'],
  ['POST', '/api/auth/sessions/refresh', 'auth'], ['DELETE', '/api/auth/sessions/{session_id}', 'auth'],
  ['POST', '/api/auth/web-signout-local', 'auth'],
  ['GET', '/api/capabilities'], ['GET', '/api/providers'], ['GET', '/api/recently-viewed'],
  ['GET POST', '/api/notebooks'], ['GET PUT DELETE', '/api/notebooks/{notebook_id}'],
  ['GET', '/api/notebooks/{notebook_id}/delete-preview'],
  ['POST DELETE', '/api/notebooks/{notebook_id}/sources/{source_id}'],
  ['GET POST', '/api/notes'], ['GET PUT DELETE', '/api/notes/{note_id}'],
  ['GET', '/api/sources'], ['POST', '/api/sources', 'multipart'], ['GET PUT DELETE', '/api/sources/{source_id}'],
  ['GET', '/api/sources/{source_id}/status'], ['POST', '/api/sources/{source_id}/retry'],
  ['GET HEAD', '/api/sources/{source_id}/download', 'download'],
  ['GET POST', '/api/sources/{source_id}/insights'], ['GET DELETE', '/api/insights/{insight_id}'],
  ['GET', '/api/commands/jobs/{job_id}'],
  ['GET POST', '/api/chat/sessions'], ['GET PUT DELETE', '/api/chat/sessions/{session_id}'],
  ['POST', '/api/chat/context'], ['POST', '/api/chat/execute'],
  ['GET POST', '/api/sources/{source_id}/chat/sessions'],
  ['GET PUT DELETE', '/api/sources/{source_id}/chat/sessions/{session_id}'],
  ['POST', '/api/sources/{source_id}/chat/sessions/{session_id}/messages', 'sse'],
  ['POST', '/api/search'], ['POST', '/api/search/ask', 'sse'],
  ['GET PUT', '/api/settings'], ['GET POST', '/api/transformations'],
  ['GET PUT', '/api/transformations/default-prompt'], ['POST', '/api/transformations/execute'],
  ['GET PUT DELETE', '/api/transformations/{transformation_id}'],
  ['POST', '/api/embed'], ['POST', '/api/embeddings/rebuild'],
  ['GET', '/api/embeddings/rebuild/{command_id}/status'],
  ['GET POST', '/api/models'], ['GET PUT', '/api/models/defaults'], ['GET', '/api/models/providers'],
  ['GET', '/api/models/discover/{provider}'], ['POST', '/api/models/sync/{provider}'],
  ['POST', '/api/models/sync'], ['GET', '/api/models/count/{provider}'],
  ['GET', '/api/models/by-provider/{provider}'], ['POST', '/api/models/auto-assign'],
  ['DELETE', '/api/models/{model_id}'], ['POST', '/api/models/{model_id}/test'],
  ['GET', '/api/credentials/status'], ['GET', '/api/credentials/env-status'],
  ['GET POST', '/api/credentials'], ['GET', '/api/credentials/by-provider/{provider}'],
  ['GET PUT DELETE', '/api/credentials/{credential_id}'], ['POST', '/api/credentials/{credential_id}/test'],
  ['POST', '/api/credentials/{credential_id}/discover'], ['POST', '/api/credentials/{credential_id}/register-models'],
  ['POST', '/api/credentials/migrate-from-provider-config'], ['POST', '/api/credentials/migrate-from-env'],
  ['GET', '/api/podcasts/episodes'], ['DELETE', '/api/podcasts/episodes/{episode_id}'],
  ['POST', '/api/podcasts/episodes/{episode_id}/retry'], ['GET', '/api/podcasts/episodes/{episode_id}/audio', 'download'],
  ['POST', '/api/podcasts/generate'], ['GET', '/api/languages'],
  ['GET POST', '/api/episode-profiles'], ['PUT DELETE', '/api/episode-profiles/{profile_id}'],
  ['POST', '/api/episode-profiles/{profile_id}/duplicate'],
  ['GET POST', '/api/speaker-profiles'], ['PUT DELETE', '/api/speaker-profiles/{profile_id}'],
  ['POST', '/api/speaker-profiles/{profile_id}/duplicate'],
  ['GET', '/api/personal/notebooks/{notebook_id}/workspace'],
  ['GET POST', '/api/personal/notebooks/{notebook_id}/semantic-index'],
  ['POST', '/api/personal/notebooks/{notebook_id}/semantic-index/preview'],
  ['PATCH', '/api/personal/notebooks/{notebook_id}/selection'],
  ['POST', '/api/personal/notebooks/{notebook_id}/sources/upload', 'multipart'],
  ['GET', '/api/personal/web-search/status'], ['POST', '/api/personal/web-search'],
  ['POST', '/api/personal/notebooks/{notebook_id}/sources/web-import'],
  ['POST', '/api/personal/notebooks/{notebook_id}/source-snapshots'],
  ['GET POST', '/api/personal/chats/{chat_session_id}/turns'],
  ['GET', '/api/personal/turns/{turn_id}/events', 'sse'],
  ['POST', '/api/personal/notebooks/{notebook_id}/notes'],
  ['PATCH', '/api/personal/notebooks/{notebook_id}/notes/{note_id}'],
  ['GET', '/api/personal/jobs/{job_id}'], ['POST', '/api/personal/jobs/{job_id}/cancel'],
  ['POST', '/api/personal/source-versions/{source_version_id}/revalidate'],
  ['POST', '/api/personal/source-versions/{source_version_id}/reparse'], ['POST', '/api/personal/search'],
  ['GET', '/api/personal/sources/{source_id}/versions'], ['GET', '/api/personal/source-versions/{source_version_id}'],
  ['GET', '/api/personal/evidence/{evidence_id}'],
  ['GET', '/api/personal/source-versions/{source_version_id}/download', 'download'],
  ['GET', '/api/personal/portable/limits'], ['POST', '/api/personal/notebooks/{notebook_id}/exports'],
  ['POST', '/api/personal/imports/portable', 'multipart'],
  ['GET', '/api/personal/exports/{export_id}/download', 'download'],
  ['GET', '/api/personal/artifacts/{artifact_id}/download', 'download'],
  ['GET DELETE', '/api/personal/connections/notebooklm'],
  ['POST', '/api/personal/connections/notebooklm/connect'], ['POST', '/api/personal/connections/notebooklm/reconnect'],
  ['GET', '/api/personal/connections/notebooklm/connect/{flow_id}'],
  ['GET', '/api/personal/notebooklm/capabilities'], ['GET POST', '/api/personal/notebooklm/notebooks'],
  ['GET', '/api/personal/notebooklm/notebooks/{remote_notebook_id}/sources'],
  ['GET', '/api/personal/notebooklm/notebooks/{remote_notebook_id}/artifacts'],
  ['POST', '/api/personal/notebooks/{notebook_id}/notebooklm-link'],
  ['POST', '/api/personal/notebooks/{notebook_id}/notebooklm-source-link'],
  ['POST', '/api/personal/notebooks/{notebook_id}/sync/notebooklm'],
  ['POST', '/api/personal/notebooks/{notebook_id}/imports/notebooklm'],
  ['POST', '/api/personal/notebooks/{notebook_id}/artifacts/audio'],
  ['POST', '/api/personal/notebooklm/artifacts/{remote_artifact_id}/download'],
]

// These two approved reads exist only on the split BFF surface.
const bffOnly: typeof routeDefinitions = [
  ['GET', '/api/personal/notebooks/{notebook_id}/workspace-view'],
  ['GET', '/api/personal/client-capabilities'],
]

function compileRoutes(definitions: typeof routeDefinitions) {
  return definitions.flatMap(([methods, template, kind = 'json']) =>
    methods.split(' ').map(method => ({
      policy: Object.freeze({ method, template, kind, headerClass: kind }),
      segments: template.split('/'),
    })))
}
const legacyRoutes = compileRoutes(routeDefinitions)
const splitRoutes = [...legacyRoutes, ...compileRoutes(bffOnly)]

// RegExp constructor avoids embedding invisible control characters in source.
const controlCharacters = new RegExp('[\\x00-\\x1f\\x7f]')

/**
 * Validate the original relative URL BEFORE parsing or forwarding it. Framework route
 * params may already be decoded and must not be used to reconstruct the input here.
 * Query values are not routing: ordinary encoded slashes/URL text remain intact.
 */
export function matchBrowserApiRoute(method: string, rawUrl: string, surface: 'split' | 'legacy'): RoutePolicy | null {
  if (!rawUrl.startsWith('/api/') || rawUrl.includes('\\') || rawUrl.includes('#')
    || controlCharacters.test(rawUrl)) return null
  const question = rawUrl.indexOf('?')
  const rawPath = question === -1 ? rawUrl : rawUrl.slice(0, question)
  const segments = rawPath.split('/')
  try {
    if (segments.slice(1).some(segment => !segment)) return null
    for (const segment of segments.slice(1)) {
      const decoded = decodeURIComponent(segment)
      if (decoded === '.' || decoded === '..' || /[\\/?#]/.test(decoded)
        || /%[a-f\d]{2}/i.test(decoded) || controlCharacters.test(decoded)) return null
    }
    if (question !== -1 && controlCharacters.test(decodeURIComponent(rawUrl.slice(question + 1)))) return null
    // WHATWG URL parsing must not silently fix routing or query syntax. Raw
    // Unicode IDs are equivalent to their UTF-8 spelling; retain the raw URL.
    const encodedUnicode = Array.from(rawUrl).map(character =>
      character.charCodeAt(0) > 127 ? encodeURIComponent(character) : character).join('')
    const parsed = new URL(rawUrl, 'https://policy.invalid')
    if (`${parsed.pathname}${parsed.search}` !== encodedUnicode
      // URL.search drops a sole trailing '?', which has no query semantics.
      && !(`${parsed.pathname}?` === encodedUnicode && rawUrl.endsWith('?'))) return null
  } catch {
    return null
  }

  return (surface === 'split' ? splitRoutes : legacyRoutes).find(route => route.policy.method === method && route.segments.length === segments.length
    && route.segments.every((segment, index) => segment.startsWith('{') || segment === segments[index]))?.policy ?? null
}

/** Response metadata only; routing and authentication stay in each adapter. */
export function proxyRetryAfter(response: Response): number | undefined {
  const value = response.headers.get('retry-after')
  return value && /^\d{1,10}$/.test(value) ? Math.max(1, Math.min(60, Number(value))) : undefined
}

/** Forward the same route-scoped request headers in both server adapters. */
export function proxyRequestHeaders(req: Request, route: RoutePolicy, access?: string, native = false): Headers {
  const headers = new Headers({ 'Accept-Encoding': 'identity' })
  for (const name of ['accept', 'content-type', 'origin', 'x-studyworkbench-csrf']) {
    const value = req.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  if (route.kind === 'download') for (const name of ['range', 'if-range', 'if-none-match', 'if-modified-since']) {
    const value = req.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  const length = req.headers.get('content-length')
  if (length && /^\d+$/.test(length)) headers.set('content-length', length)
  if (access) headers.set('Authorization', `Bearer ${access}`)
  else if (native && req.headers.has('authorization')) headers.set('Authorization', req.headers.get('authorization')!)
  if (route.kind === 'sse') headers.set('Accept', 'text/event-stream')
  return headers
}


export function proxyResponseHeaders(upstream: Response, route: RoutePolicy): Headers {
  const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  const allowed = ['content-type', 'content-disposition', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'vary']
  for (const name of allowed) { const value = upstream.headers.get(name); if (value !== null) headers.set(name, value) }
  // Node fetch decompresses upstream bytes. Request identity, and never relay a
  // stale compressed length/encoding if the server ignores that request.
  if (!upstream.headers.has('content-encoding') || upstream.headers.get('content-encoding') === 'identity') {
    const length = upstream.headers.get('content-length')
    if (length && /^\d+$/.test(length)) headers.set('Content-Length', length)
  }
  if (upstream.status === 401) headers.set('WWW-Authenticate', 'Bearer')
  const retry = proxyRetryAfter(upstream)
  if (retry !== undefined) headers.set('Retry-After', String(retry))
  if (route.kind === 'sse' && upstream.ok) {
    headers.set('Content-Type', 'text/event-stream; charset=utf-8')
    headers.set('Cache-Control', 'no-store, no-transform')
    headers.set('X-Accel-Buffering', 'no')
    headers.delete('content-length')
  }
  return headers
}

export const PROXY_BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const ERROR_STATUS: Record<string, number> = {
  AUTH_INVALID_REQUEST: 400, AUTH_MIXED_CREDENTIALS: 400, AUTH_INVALID_CREDENTIALS: 401,
  AUTH_REQUIRED: 401, ACCESS_EXPIRED: 401, REFRESH_REJECTED: 401, AUTH_PENDING: 401,
  CROSS_SITE_REQUEST: 403, AUTH_BODY_TOO_LARGE: 413, AUTH_UNSUPPORTED_MEDIA_TYPE: 415,
  AUTH_RATE_LIMITED: 429, AUTH_BUSY: 429, AUTH_UNAVAILABLE: 503,
}

export function proxyStatusForCode(code: string): number | undefined {
  return Object.hasOwn(ERROR_STATUS, code) ? ERROR_STATUS[code] : undefined
}

export function proxyFailureResponse(code: string, status?: number, retryAfter?: number): Response {
  const headers = new Headers(PROXY_BASE_HEADERS)
  const actualStatus = status ?? proxyStatusForCode(code) ?? 502
  if (actualStatus === 401) headers.set('WWW-Authenticate', 'Bearer')
  if (retryAfter !== undefined) headers.set('Retry-After', String(Math.max(1, Math.min(60, retryAfter))))
  return Response.json({ error: { code, message: code === 'CROSS_SITE_REQUEST' ? 'Cross-site request rejected.' : 'Request could not be completed.' } }, { status: actualStatus, headers })
}

export const PROXY_AUTH_BYTES = 8192
export class ProxyFailure extends Error {
  constructor(readonly code: string, readonly status = proxyStatusForCode(code) ?? 502, readonly retryAfter?: number) { super(code) }
}
function isProxyJsonObject(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value) }
/** Bounded incremental reads for auth JSON only; never used on an upload/SSE/download. */
export async function readProxyBytes(body: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array> {
  if (!body) return new Uint8Array()
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) { void reader.cancel().catch(() => {}); throw new ProxyFailure('AUTH_BODY_TOO_LARGE') }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}
export async function readProxyJson(body: ReadableStream<Uint8Array> | null, limit = PROXY_AUTH_BYTES): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readProxyBytes(body, limit)))
    if (!isProxyJsonObject(value)) throw new Error()
    return value
  } catch (error) {
    if (error instanceof ProxyFailure) throw error
    throw new ProxyFailure('AUTH_INVALID_REQUEST')
  }
}

export function isProxyJsonContentType(headers: Headers): boolean { return headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json' }
export function cancelProxyBody(body: ReadableStream<Uint8Array> | null): void { if (body) void body.cancel().catch(() => {}) }
export async function readNativeProxyJson(response: Response, limit = PROXY_AUTH_BYTES): Promise<Record<string, unknown>> {
  if (!isProxyJsonContentType(response.headers)) { cancelProxyBody(response.body); throw new ProxyFailure('AUTH_UNAVAILABLE') }
  try { return await readProxyJson(response.body, limit) }
  catch { throw new ProxyFailure('AUTH_UNAVAILABLE') }
}
export async function readProxyAuthBody(req: Request, empty = false): Promise<Record<string, unknown>> {
  const length = req.headers.get('content-length')
  if (length !== null && !/^\d+$/.test(length)) throw new ProxyFailure('AUTH_INVALID_REQUEST')
  if (length !== null && Number(length) > PROXY_AUTH_BYTES) throw new ProxyFailure('AUTH_BODY_TOO_LARGE')
  if (!empty && !isProxyJsonContentType(req.headers)) throw new ProxyFailure('AUTH_UNSUPPORTED_MEDIA_TYPE')
  if (empty) {
    if ((await readProxyBytes(req.body, PROXY_AUTH_BYTES)).length) throw new ProxyFailure('AUTH_INVALID_REQUEST')
    return {}
  }
  return readProxyJson(req.body)
}
export function hasExactProxyFields(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}
export function readProxyLoginInput(body: Record<string, unknown>): { password: string; device_name: string } {
  if (!hasExactProxyFields(body, ['password', 'device_name']) || typeof body.password !== 'string' || typeof body.device_name !== 'string'
    || new TextEncoder().encode(body.password).byteLength > 4096) throw new ProxyFailure('AUTH_INVALID_REQUEST')
  const name = body.device_name.trim()
  if (Array.from(name).length < 1 || Array.from(name).length > 80) throw new ProxyFailure('AUTH_INVALID_REQUEST')
  return { password: body.password, device_name: name }
}
export function hasProxyCredentialFields(body: Record<string, unknown>): boolean {
  return ['access_token', 'refresh_token', 'session_id', 'token'].some(key => Object.hasOwn(body, key))
}
/** Normalize upstream failures without exposing raw error details to the browser. */
export async function proxyUpstreamError(
  response: Response,
  readBoundedJson: (body: ReadableStream<Uint8Array> | null) => Promise<Record<string, unknown>>,
): Promise<[code: string, status: number, retryAfter: number | undefined]> {
  const { status } = response
  let code: unknown
  try {
    const { error } = await readBoundedJson(response.body)
    if (error && typeof error === 'object' && !Array.isArray(error)) code = (error as Record<string, unknown>).code
  } catch { /* Unreadable responses use the generic public code. */ }
  const retryAfter = proxyRetryAfter(response)
  if (typeof code === 'string' && proxyStatusForCode(code) === status) return [code, status, retryAfter]
  return ['AUTH_UNAVAILABLE', status >= 400 && status <= 599 ? status : 502, retryAfter]
}

/** Serialize auth-store outcomes consistently on both browser proxy surfaces. */
export function proxyAuthOutcomeResponse(outcome:
  | { kind: 'confirmed' | 'pending' | 'refresh-needed'; metadata: unknown }
  | { kind: 'reauth-required' | 'unavailable' | 'busy' },
): Response {
  if (outcome.kind === 'confirmed') return Response.json(outcome.metadata, { headers: PROXY_BASE_HEADERS })
  if (outcome.kind === 'pending') return proxyFailureResponse('AUTH_PENDING')
  if (outcome.kind === 'refresh-needed') return proxyFailureResponse('ACCESS_EXPIRED')
  if (outcome.kind === 'reauth-required') return proxyFailureResponse('AUTH_REQUIRED')
  return outcome.kind === 'busy' ? proxyFailureResponse('AUTH_BUSY', 429, 1) : proxyFailureResponse('AUTH_UNAVAILABLE')
}

/** Peek only bounded JSON 401 errors; reconstruct every original byte, including
 * oversized/non-auth errors, without cloning or buffering resource streams. */
export async function observeProxyResourceError(
  response: Response, maxBytes: number, onObserved: (code: 'AUTH_REQUIRED' | 'ACCESS_EXPIRED') => void,
): Promise<ReadableStream<Uint8Array> | null> {
  if (response.status !== 401 || response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json' || !response.body) return response.body
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let ended = false
  try {
    while (size <= maxBytes) {
      const next = await reader.read()
      if (next.done) { ended = true; break }
      chunks.push(next.value); size += next.value.byteLength
    }
    if (ended && size <= maxBytes) {
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
      try {
        const value = JSON.parse(new TextDecoder().decode(bytes))
        const code: unknown = value?.error?.code
        if (code === 'AUTH_REQUIRED' || code === 'ACCESS_EXPIRED') onObserved(code)
      } catch { /* Non-auth errors retain their original status and bytes. */ }
    }
  } catch (error) { reader.releaseLock(); throw error }
  return new ReadableStream<Uint8Array>({
    start(controller) { for (const chunk of chunks) controller.enqueue(chunk); if (ended) { reader.releaseLock(); controller.close() } },
    async pull(controller) {
      if (ended) return
      try { const next = await reader.read(); if (next.done) { ended = true; reader.releaseLock(); controller.close() } else controller.enqueue(next.value) }
      catch (error) { ended = true; reader.releaseLock(); controller.error(error) }
    },
    async cancel(reason) { if (!ended) { ended = true; try { await reader.cancel(reason) } finally { reader.releaseLock() } } },
  })
}

/** Public bootstrap is metadata-only; callers own ingress checks and request-local headers. */
export async function readProxyPublicMetadata({
  signal, readiness, fetchMetadata, upstreamError,
}: {
  signal: AbortSignal
  readiness: (signal: AbortSignal) => Promise<unknown>
  fetchMetadata: (signal: AbortSignal) => Promise<Response>
  upstreamError: (response: Response) => Promise<ProxyFailure>
}): Promise<Record<string, unknown>> {
  await readiness(AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
  // The caller's resource signal, not the readiness deadline, owns this lookup.
  const response = await fetchMetadata(signal)
  if (response.status !== 200) throw await upstreamError(response)
  const body = await readNativeProxyJson(response)
  if (typeof body.version !== 'string'
    || Object.hasOwn(body, 'latestVersion') && body.latestVersion !== null && typeof body.latestVersion !== 'string'
    || Object.hasOwn(body, 'hasUpdate') && typeof body.hasUpdate !== 'boolean'
    || Object.hasOwn(body, 'dbStatus') && !['online', 'offline'].includes(body.dbStatus as string)) throw new ProxyFailure('AUTH_UNAVAILABLE')
  return Object.fromEntries(['version', 'latestVersion', 'hasUpdate', 'dbStatus']
    .filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]]))
}

/** Forward a resource without buffering its stream or changing the adapter's ingress policy. */
export async function forwardProxyResource({
  request, route, target, fetcher, accessToken, explicit, legacy,
  checkIngress, onAuthFailure,
}: {
  request: Request
  route: RoutePolicy
  target: string
  fetcher: (url: string, init: RequestInit) => Promise<Response>
  accessToken: string | undefined
  explicit: boolean
  legacy: boolean
  checkIngress?: (response: Response, route: RoutePolicy) => void
  onAuthFailure?: (code: 'AUTH_REQUIRED' | 'ACCESS_EXPIRED') => void
}): Promise<Response> {
  const headers = proxyRequestHeaders(request, route, accessToken, explicit)
  if (legacy && route.kind === 'sse' && request.method === 'POST') headers.set('Content-Type', 'application/json')
  const init: RequestInit & { duplex?: 'half' } = {
    method: request.method, headers, cache: 'no-store', redirect: 'manual', signal: request.signal,
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && request.body) {
    init.body = request.body
    init.duplex = 'half'
  }
  const upstream = await fetcher(target, init)
  if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
    cancelProxyBody(upstream.body)
    throw new ProxyFailure('UPSTREAM_UNAVAILABLE', 502)
  }
  checkIngress?.(upstream, route)
  const body = onAuthFailure ? await observeProxyResourceError(upstream, PROXY_AUTH_BYTES, onAuthFailure) : upstream.body
  return new Response(request.method === 'HEAD' || [204, 205, 304].includes(upstream.status) ? null : body,
    { status: upstream.status, headers: proxyResponseHeaders(upstream, route) })
}
