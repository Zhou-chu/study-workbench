import { matchBrowserApiRoute, type RoutePolicy } from '../../../../packages/session-core/src/proxy-route-policy'
export { isAllowedWebRead, proxyResponseHeaders, proxyRequestHeaders, proxyRetryAfter, proxyUpstreamError, PROXY_BASE_HEADERS, proxyFailureResponse, proxyStatusForCode, ProxyFailure, PROXY_AUTH_BYTES, isProxyJsonContentType, cancelProxyBody, readNativeProxyJson, readProxyPublicMetadata, forwardProxyResource, readProxyAuthBody, hasExactProxyFields, readProxyLoginInput, hasProxyCredentialFields, readProxyJson, observeProxyResourceError, proxyAuthOutcomeResponse, type RouteHeaderClass, type RouteKind, type RoutePolicy } from '../../../../packages/session-core/src/proxy-route-policy'
import { WEB_SESSION_PROTOCOL, type WebSessionMode } from '@/lib/types/config'

export interface WebSessionConfig {
  mode: WebSessionMode
  publicOrigin: string | null
  internalOrigin: string
  cookieName: '__Host-sw-session' | 'sw-session'
  secure: boolean
  nativePassthrough: boolean
  webSessionProtocol: typeof WEB_SESSION_PROTOCOL | null
}

function unavailable(): never {
  // Never include the invalid configuration value in errors or logs.
  throw new Error('AUTH_UNAVAILABLE')
}

function booleanFlag(value: string | undefined): boolean {
  if (value === undefined || value === 'false') return false
  if (value === 'true') return true
  return unavailable()
}

function exactOrigin(value: string, allowTrailingSlash = false): URL {
  try {
    const url = new URL(value)
    const expected = allowTrailingSlash && value.endsWith('/') ? `${url.origin}/` : url.origin
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || value !== expected || value.includes('*')) return unavailable()
    return url
  } catch {
    return unavailable()
  }
}

/** Server configuration only. Caller-supplied headers/URLs never select an origin. */
export function getWebSessionConfig(): WebSessionConfig {
  const mode = process.env.STUDY_WORKBENCH_AUTH_MODE ?? 'legacy_password'
  if (mode !== 'legacy_password' && mode !== 'device_sessions') return unavailable()

  const nativePassthrough = booleanFlag(process.env.STUDY_WORKBENCH_WEB_NATIVE_PASSTHROUGH)
  const allowLoopback = booleanFlag(process.env.STUDY_WORKBENCH_WEB_ALLOW_INSECURE_LOOPBACK)
  const internalOrigin = exactOrigin(process.env.INTERNAL_API_URL ?? 'http://localhost:5055', true).origin
  const base = { mode, internalOrigin, nativePassthrough } as const
  if (mode === 'legacy_password') {
    return { ...base, publicOrigin: null, cookieName: '__Host-sw-session', secure: true, webSessionProtocol: null }
  }

  const configuredOrigin = process.env.STUDY_WORKBENCH_WEB_ORIGIN
  if (configuredOrigin === undefined) return unavailable()
  const publicUrl = exactOrigin(configuredOrigin)
  const secure = publicUrl.protocol === 'https:'
  if (!secure && (!allowLoopback || process.env.NODE_ENV === 'production'
    || !['127.0.0.1', '[::1]'].includes(publicUrl.hostname))) return unavailable()

  const origins = (process.env.STUDY_WORKBENCH_AUTH_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean)
  for (const origin of origins) exactOrigin(origin)
  if (!origins.includes(configuredOrigin)) return unavailable()

  return {
    ...base, publicOrigin: configuredOrigin, cookieName: secure ? '__Host-sw-session' : 'sw-session',
    secure, webSessionProtocol: WEB_SESSION_PROTOCOL,
  }
}

export function matchApiRoute(method: string, rawUrl: string): RoutePolicy | null {
  return matchBrowserApiRoute(method, rawUrl, 'legacy')
}
