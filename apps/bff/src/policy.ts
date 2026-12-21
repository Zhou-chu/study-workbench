import { matchBrowserApiRoute, type RoutePolicy } from '../../../packages/session-core/src/proxy-route-policy.js'
export { isAllowedWebRead, proxyResponseHeaders, proxyRequestHeaders, proxyRetryAfter, proxyUpstreamError, PROXY_BASE_HEADERS, proxyFailureResponse, proxyStatusForCode, ProxyFailure, PROXY_AUTH_BYTES, isProxyJsonContentType, cancelProxyBody, readNativeProxyJson, readProxyPublicMetadata, forwardProxyResource, readProxyAuthBody, hasExactProxyFields, readProxyLoginInput, hasProxyCredentialFields, readProxyJson, observeProxyResourceError, proxyAuthOutcomeResponse, type RouteHeaderClass, type RouteKind, type RoutePolicy } from '../../../packages/session-core/src/proxy-route-policy.js'

export function matchApiRoute(method: string, rawUrl: string): RoutePolicy | null {
  return matchBrowserApiRoute(method, rawUrl, 'split')
}

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
function rejection(status: number): Response {
  return Response.json({ error: { code: 'AUTH_INVALID_REQUEST', message: 'Request could not be completed.' } },
    { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
}
/** Used on IncomingMessage.url BEFORE Request/URL can normalize the target. */
export function gateRequestTarget(method: string, rawTarget: string, headers: Headers): Response | null {
  if (rawTarget === '/config') return method === 'GET' ? null : rejection(405)
  const allowed = METHODS.filter(candidate => matchApiRoute(candidate, rawTarget))
  if (!allowed.length) return rejection(404)
  if (method === 'OPTIONS') {
    const requested = headers.get('access-control-request-method')
    if (requested !== null && !allowed.includes(requested)) return rejection(405)
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Allow: [...allowed, 'OPTIONS'].join(', ') } })
  }
  return allowed.includes(method) ? null : rejection(405)
}
