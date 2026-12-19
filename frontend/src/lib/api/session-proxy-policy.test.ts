import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionProxyRouteExamples as examples } from '../../test/fixtures/session-proxy-route-examples'
import { getWebSessionConfig, isAllowedWebRead, matchApiRoute, proxyResponseHeaders, proxyRetryAfter, proxyFailureResponse, observeProxyResourceError, proxyAuthOutcomeResponse, proxyUpstreamError, readProxyJson, readProxyAuthBody, readNativeProxyJson, readProxyLoginInput, type RoutePolicy } from './session-proxy-policy'

const WEB_ORIGIN = 'https://workbench.example'
const deviceEnv = () => {
  vi.stubEnv('STUDY_WORKBENCH_AUTH_MODE', 'device_sessions')
  vi.stubEnv('STUDY_WORKBENCH_WEB_ORIGIN', WEB_ORIGIN)
  vi.stubEnv('STUDY_WORKBENCH_AUTH_ORIGINS', `https://other.example, ${WEB_ORIGIN}`)
}

beforeEach(() => {
  for (const key of ['STUDY_WORKBENCH_AUTH_MODE', 'STUDY_WORKBENCH_WEB_ORIGIN',
    'STUDY_WORKBENCH_AUTH_ORIGINS', 'STUDY_WORKBENCH_WEB_NATIVE_PASSTHROUGH',
    'STUDY_WORKBENCH_WEB_ALLOW_INSECURE_LOOPBACK', 'INTERNAL_API_URL']) {
    vi.stubEnv(key, undefined)
  }
})
afterEach(() => vi.unstubAllEnvs())

describe('metadata safe-read boundary', () => {
  const allowedHeaders: Record<string, string>[] = [{}, { origin: WEB_ORIGIN }, { 'sec-fetch-site': 'same-origin' },
    { origin: WEB_ORIGIN, 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }]
  it.each(allowedHeaders)('allows absent/exact origin and safe metadata %j', headers => {
    expect(isAllowedWebRead(new Headers(headers), WEB_ORIGIN)).toBe(true)
  })
  const rejectedHeaders: Record<string, string>[] = [{ origin: 'https://foreign.example' }, { origin: 'null' }, { origin: '' },
    { origin: `${WEB_ORIGIN}/` }, { origin: `${WEB_ORIGIN}, ${WEB_ORIGIN}` },
    { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': '' }, { 'sec-fetch-site': 'SAME-ORIGIN' }]
  it.each(rejectedHeaders)('rejects foreign/ambiguous origin or metadata %j', headers => {
    expect(isAllowedWebRead(new Headers(headers), WEB_ORIGIN)).toBe(false)
  })
})

describe('getWebSessionConfig', () => {
  it('defaults only absent mode to legacy with native passthrough disabled', () => {
    expect(getWebSessionConfig()).toEqual({
      mode: 'legacy_password', publicOrigin: null, internalOrigin: 'http://localhost:5055',
      cookieName: '__Host-sw-session', secure: true, nativePassthrough: false,
      webSessionProtocol: null,
    })
    vi.stubEnv('STUDY_WORKBENCH_AUTH_MODE', 'legacy_password')
    expect(getWebSessionConfig().mode).toBe('legacy_password')
  })

  it.each(['', ' ', 'DEVICE_SESSIONS', 'false', 'unknown'])('rejects explicit mode %j', mode => {
    vi.stubEnv('STUDY_WORKBENCH_AUTH_MODE', mode)
    expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE')
  })

  it('returns fixed server-only destination and stable Web protocol metadata', () => {
    deviceEnv()
    vi.stubEnv('INTERNAL_API_URL', 'http://api:5055')
    vi.stubEnv('API_URL', 'https://external.example')
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://external.example')
    expect(getWebSessionConfig()).toEqual({
      mode: 'device_sessions', publicOrigin: WEB_ORIGIN, internalOrigin: 'http://api:5055',
      cookieName: '__Host-sw-session', secure: true, nativePassthrough: false,
      webSessionProtocol: 'bff-memory-v1',
    })
  })

  it.each([undefined, '', 'http://workbench.example', 'https://workbench.example/',
    'https://workbench.example/path', 'https://u:p@workbench.example',
    'https://workbench.example?', 'https://workbench.example#',
    'https://workbench.example:443', 'https://WORKBENCH.example',
    ' https://workbench.example', 'https://workbench.example https://evil.example',
    'https://workbench.example,https://evil.example', 'https://*.example'])('rejects nonexact Web origin %j', origin => {
    deviceEnv()
    vi.stubEnv('STUDY_WORKBENCH_WEB_ORIGIN', origin)
    expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE')
  })

  it('requires the exact configured Web origin in the API allowlist', () => {
    deviceEnv()
    vi.stubEnv('STUDY_WORKBENCH_AUTH_ORIGINS', 'https://other.example')
    expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE')
    vi.stubEnv('STUDY_WORKBENCH_AUTH_ORIGINS', `${WEB_ORIGIN},https://other.example/path`)
    expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE')
  })

  it.each(['http://127.0.0.1:3000', 'http://[::1]:3000'])('allows explicit nonproduction literal loopback %s', origin => {
    deviceEnv()
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('STUDY_WORKBENCH_WEB_ORIGIN', origin)
    vi.stubEnv('STUDY_WORKBENCH_AUTH_ORIGINS', origin)
    expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE')
    vi.stubEnv('STUDY_WORKBENCH_WEB_ALLOW_INSECURE_LOOPBACK', 'true')
    expect(getWebSessionConfig()).toMatchObject({ cookieName: 'sw-session', secure: false, publicOrigin: origin })
    vi.stubEnv('NODE_ENV', 'production')
    expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE')
  })

  it.each(['http://localhost:3000', 'http://127.1:3000', 'http://2130706433:3000',
    'http://0.0.0.0:3000', 'http://local.example:3000', 'http://127.0.0.1.evil.example'])('never infers literal loopback from %s', origin => {
    deviceEnv()
    vi.stubEnv('STUDY_WORKBENCH_WEB_ORIGIN', origin)
    vi.stubEnv('STUDY_WORKBENCH_AUTH_ORIGINS', origin)
    vi.stubEnv('STUDY_WORKBENCH_WEB_ALLOW_INSECURE_LOOPBACK', 'true')
    expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE')
  })

  it.each(['', 'yes', '1', 'TRUE', ' false'])('rejects ambiguous boolean %j', value => {
    vi.stubEnv('STUDY_WORKBENCH_WEB_NATIVE_PASSTHROUGH', value)
    expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE')
    vi.stubEnv('STUDY_WORKBENCH_WEB_NATIVE_PASSTHROUGH', undefined)
    vi.stubEnv('STUDY_WORKBENCH_WEB_ALLOW_INSECURE_LOOPBACK', value)
    expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE')
  })

  it('accepts only explicit true to enable separately gated native passthrough', () => {
    vi.stubEnv('STUDY_WORKBENCH_WEB_NATIVE_PASSTHROUGH', 'false')
    expect(getWebSessionConfig().nativePassthrough).toBe(false)
    vi.stubEnv('STUDY_WORKBENCH_WEB_NATIVE_PASSTHROUGH', 'true')
    expect(getWebSessionConfig().nativePassthrough).toBe(true)
  })

  it.each(['', '//api:5055', 'ftp://api:5055', 'http://user:pass@api:5055',
    'http://api:5055/api', 'http://api:5055/../', 'http://api:5055?x=1', 'http://api:5055#x',
    'http://api:5055?', 'http://api:5055#', 'http://api:5055\\', ' http://api:5055',
    'http://api:5055\n'])('rejects unsafe fixed upstream %j', origin => {
    vi.stubEnv('INTERNAL_API_URL', origin)
    expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE')
  })

  it.each(['http://api:5055', 'https://api.example', 'http://[::1]:5055'])('accepts internal HTTP(S) authority %s', origin => {
    vi.stubEnv('INTERNAL_API_URL', origin)
    expect(getWebSessionConfig().internalOrigin).toBe(origin)
    vi.stubEnv('INTERNAL_API_URL', `${origin}/`)
    expect(getWebSessionConfig().internalOrigin).toBe(origin)
  })
})

// Deliberately checked-in review fixture, not permission generated from OpenAPI.
// Every addition requires review of both actual schema and current browser use.
describe('matchApiRoute', () => {
  it.each(examples)('allows reviewed $method $template as $kind', ({ method, template, kind, url }) => {
    expect(matchApiRoute(method, `${url}?scope=selected&name=a%2Fb%3Fc%23d&name=two+words`))
      .toEqual({ method, template, kind, headerClass: kind })
  })

  it.each([
    ['PUT', '/api/personal/notebooks/n/semantic-index'], ['PATCH', '/api/personal/notebooks/n/semantic-index'],
    ['DELETE', '/api/personal/notebooks/n/semantic-index'], ['HEAD', '/api/personal/notebooks/n/semantic-index'],
    ['OPTIONS', '/api/personal/notebooks/n/semantic-index'], ['GET', '/api/personal/notebooks/n/semantic-index/preview'],
    ['POST', '/api/personal/notebooks/n/semantic-index/retry'], ['POST', '/api/personal/notebooks/n/semantic-index/preview/extra'],
    ['POST', '/api/personal/notebooks/n/semantic%2dindex'], ['POST', '/api/personal/notebooks/n%2Fother/semantic-index'],
    ['GET', '/api/commands/registry/debug'], ['POST', '/api/commands/jobs'],
    ['GET', '/api/models/not-an-implemented-route'], ['GET', '/api/unknown'],
    ['TRACE', '/api/notebooks'], ['OPTIONS', '/api/notebooks'], ['HEAD', '/api/notebooks'],
    ['PATCH', '/api/notebooks'], ['get', '/api/notebooks'],
    ['GET', 'https://workbench.example/api/notebooks'], ['GET', '//evil.example/api/notebooks'],
    ['GET', '/api//notebooks'], ['GET', '/api/notebooks/'], ['GET', '/api/./notebooks'],
    ['GET', '/api/notes/../notebooks'], ['GET', '/api/notes/%2E%2e'],
    ['GET', '/api/notes/.%2e'], ['GET', '/api/notes/%252e%252e'],
    ['GET', '/api/notes/part%2Fother'], ['GET', '/api/notes/part%5cother'],
    ['GET', '/api/notes/%252Fother'], ['GET', '/api/notes/%255Cother'],
    ['GET', '/api/notes/part%3fquery'], ['GET', '/api/notes/part%23hash'],
    ['GET', '/api/notes/part\\other'], ['GET', '/api/notes/part\tother'],
    ['GET', '/api/notes/part\nother'], ['GET', '/api/notes/part%00other'],
    ['GET', '/api/notes/part%7Fother'], ['GET', '/api/notes/%'],
    ['GET', '/api/notes/%C0%AF'], ['GET', '/api/notes/%ZZ'],
    ['GET', '/api/notebooks?query=%ZZ'], ['GET', '/api/notebooks?query=%0a'],
    ['GET', '/api/notebooks#ignored'], ['GET', '/api/notes/<id>'],
    ['GET', '/api/notes/a b'], ['GET', '/api/notes/\ud800'],
  ])('denies malformed/unreviewed %s %j', (method, url) => {
    expect(matchApiRoute(method, url)).toBeNull()
  })

  it.each(['source:资料', 'source%3A%E8%B5%84%E6%96%99', 'source:📝', 'source:version..2'])('preserves legitimate ID %s', id => {
    expect(matchApiRoute('GET', `/api/sources/${id}`)).toMatchObject({ template: '/api/sources/{source_id}' })
  })

  it('does not treat encoded static names as reviewable routes', () => {
    expect(matchApiRoute('GET', '/api/%6eotebooks')).toBeNull()
    expect(matchApiRoute('POST', '/api/credentials/%6digrate-encryption')).toBeNull()
  })
})

describe('shared proxy response metadata', () => {
  const download: RoutePolicy = { method: 'GET', template: '/api/sources/{source_id}/download', kind: 'download', headerClass: 'download' }
  const stream: RoutePolicy = { method: 'POST', template: '/api/search/ask', kind: 'sse', headerClass: 'sse' }

  it.each([
    [{}, '4'],
    [{ 'content-encoding': 'identity' }, '4'],
    [{ 'content-encoding': 'gzip' }, null],
  ] as [Record<string, string>, string | null][])('keeps range metadata and only usable length for %j', (encoding, length) => {
    const upstream = new Response(null, { status: 206, headers: {
      'content-range': 'bytes 0-3/12', 'content-length': '4', 'accept-ranges': 'bytes', ...encoding,
    } })
    const headers = proxyResponseHeaders(upstream, download)
    expect(headers.get('content-range')).toBe('bytes 0-3/12')
    expect(headers.get('accept-ranges')).toBe('bytes')
    expect(headers.get('content-length')).toBe(length)
    expect(headers.has('content-encoding')).toBe(false)
  })

  it.each([
    [undefined, undefined], ['0', 1], ['12', 12], ['90', 60], ['Thu, 01 Jan 2026 00:00:00 GMT', undefined],
  ] as [string | undefined, number | undefined][])('bounds retry guidance %s', (retry, expected) => {
    const upstream = new Response(null, { status: 429, headers: retry === undefined ? {} : { 'retry-after': retry } })
    expect(proxyRetryAfter(upstream)).toBe(expected)
    expect(proxyResponseHeaders(upstream, stream).get('retry-after')).toBe(expected === undefined ? null : String(expected))
  })

  it('sets no-buffering headers only on successful streams', () => {
    const success = proxyResponseHeaders(new Response(null, { headers: { 'content-length': '42' } }), stream)
    expect(success.get('content-type')).toBe('text/event-stream; charset=utf-8')
    expect(success.get('cache-control')).toBe('no-store, no-transform')
    expect(success.get('x-accel-buffering')).toBe('no')
    expect(success.has('content-length')).toBe(false)

    const denied = proxyResponseHeaders(new Response(null, { status: 401, headers: { 'content-type': 'application/json' } }), stream)
    expect(denied.get('content-type')).toBe('application/json')
    expect(denied.get('cache-control')).toBe('no-store')
    expect(denied.get('www-authenticate')).toBe('Bearer')
    expect(denied.has('x-accel-buffering')).toBe(false)
  })
})

describe('shared browser proxy failure responses', () => {
  it.each([
    ['AUTH_REQUIRED', undefined, undefined, 401, 'Bearer', null, 'Request could not be completed.'],
    ['CROSS_SITE_REQUEST', undefined, undefined, 403, null, null, 'Cross-site request rejected.'],
    ['AUTH_BUSY', undefined, 0, 429, null, '1', 'Request could not be completed.'],
    ['AUTH_UNAVAILABLE', 504, 120, 504, null, '60', 'Request could not be completed.'],
    ['ROUTE_UNAVAILABLE', undefined, undefined, 502, null, null, 'Request could not be completed.'],
  ] as const)('preserves public status and headers for %s', async (code, override, delay, status, auth, retry, message) => {
    const response = proxyFailureResponse(code, override, delay)
    expect(response.status).toBe(status)
    expect(response.headers.get('www-authenticate')).toBe(auth)
    expect(response.headers.get('retry-after')).toBe(retry)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await response.json()).toEqual({ error: { code, message } })
  })
})

describe('shared browser proxy session observation', () => {
  it.each([200, 401])('preserves response bytes and observes only the applicable status (%s)', async status => {
    const body = '{ "error": { "code": "ACCESS_EXPIRED" } }'
    const response = new Response(body, { status, headers: { 'content-type': 'application/json; charset=utf-8' } })
    const observed: string[] = []
    const output = await observeProxyResourceError(response, 8192, code => observed.push(code))
    expect(await new Response(output).text()).toBe(body)
    expect(observed).toEqual(status === 401 ? ['ACCESS_EXPIRED'] : [])
  })
})

describe('shared proxy auth outcome responses', () => {
  const metadata = { session_id: 'test-session', access_expires_at: 'later', refresh_expires_at: 'later', generation: 1 }
  it('returns confirmed metadata with cache protection', async () => {
    const response = proxyAuthOutcomeResponse({ kind: 'confirmed', metadata })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await response.json()).toEqual(metadata)
  })

  it.each([
    ['pending', 'AUTH_PENDING', 401, null],
    ['refresh-needed', 'ACCESS_EXPIRED', 401, null],
    ['reauth-required', 'AUTH_REQUIRED', 401, null],
    ['busy', 'AUTH_BUSY', 429, '1'],
    ['unavailable', 'AUTH_UNAVAILABLE', 503, null],
  ] as const)('maps %s without returning session metadata', async (kind, code, status, retry) => {
    const response = proxyAuthOutcomeResponse({ kind, metadata })
    expect(response.status).toBe(status)
    expect(response.headers.get('retry-after')).toBe(retry)
    expect(response.headers.get('www-authenticate')).toBe(status === 401 ? 'Bearer' : null)
    expect(await response.json()).toEqual({ error: { code, message: 'Request could not be completed.' } })
  })
})

describe('shared proxy upstream errors', () => {
  it.each([
    [429, { error: { code: 'AUTH_RATE_LIMITED' } }, 'AUTH_RATE_LIMITED', 429],
    [503, { error: { code: 'AUTH_RATE_LIMITED' } }, 'AUTH_UNAVAILABLE', 503],
    [404, { error: { code: 'NOT_FOUND' } }, 'AUTH_UNAVAILABLE', 404],
    [200, { error: [] }, 'AUTH_UNAVAILABLE', 502],
  ] as const)('retains only a recognized code with matching status (%s)', async (status, body, code, visibleStatus) => {
    const response = new Response(null, { status, headers: { 'retry-after': '120' } })
    expect(await proxyUpstreamError(response, async () => body)).toEqual([code, visibleStatus, 60])
  })
  it('falls back when the bounded reader cannot decode the body', async () => {
    const response = new Response(null, { status: 504 })
    expect(await proxyUpstreamError(response, async () => { throw new Error('unreadable response') }))
      .toEqual(['AUTH_UNAVAILABLE', 504, undefined])
  })
})

describe('shared bounded JSON reader', () => {
  it('decodes a Chinese JSON object split across byte chunks at the exact limit', async () => {
    const bytes = new TextEncoder().encode('{"title":"资料"}')
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    } })
    expect(await readProxyJson(stream, bytes.length)).toEqual({ title: '资料' })
    expect(stream.locked).toBe(false)
  })
  it.each(['[]', 'null', '{unfinished'])('rejects non-object or incomplete JSON %s', async body => {
    await expect(readProxyJson(new Response(body).body, 64)).rejects.toMatchObject({ code: 'AUTH_INVALID_REQUEST', status: 400 })
  })
  it('cancels an oversized stream and releases its reader', async () => {
    const cancel = vi.fn()
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(Uint8Array.of(1, 2, 3)) }, cancel })
    await expect(readProxyJson(stream, 2)).rejects.toMatchObject({ code: 'AUTH_BODY_TOO_LARGE', status: 413 })
    expect(cancel).toHaveBeenCalledOnce()
    expect(stream.locked).toBe(false)
  })
})

describe('shared auth proxy body policy', () => {
  it('reads JSON with media type parameters and permits a truly empty request', async () => {
    const req = new Request(WEB_ORIGIN, { method: 'POST', headers: { 'Content-Type': 'Application/JSON; charset=utf-8' }, body: '{"device_name":"台式机"}' })
    await expect(readProxyAuthBody(req)).resolves.toEqual({ device_name: '台式机' })
    await expect(readProxyAuthBody(new Request(WEB_ORIGIN, { method: 'POST' }), true)).resolves.toEqual({})
  })

  it('maps a non-JSON native response to unavailable and cancels its body', async () => {
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({ cancel }), { headers: { 'Content-Type': 'text/plain' } })
    await expect(readNativeProxyJson(response)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' })
    expect(cancel).toHaveBeenCalledOnce()
  })
})

it('trims the device label but preserves the password in shared login input', () => {
  expect(readProxyLoginInput({password:' pass ',device_name:'  台式机  '}))
    .toEqual({password:' pass ',device_name:'台式机'})
  expect(() => readProxyLoginInput({password:'pass',device_name:'台'.repeat(81)}))
    .toThrow(expect.objectContaining({code:'AUTH_INVALID_REQUEST'}))
})
