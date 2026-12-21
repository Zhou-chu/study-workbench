import { afterEach, expect, it, vi } from 'vitest';
import { loadRuntimeConfig, parseSessionMetadata, parseWebStatus } from '../../data/config';
const config = { apiUrl: '', auth_mode: 'legacy_password', web_session_protocol: null, client_contracts: ['workspace-view-v1'], ui_transport_protocol: 1 };
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } }); }

afterEach(() => vi.unstubAllGlobals());

it('rejects non-same-origin config, incompatible protocol and malformed session metadata', async () => {
    for (const patch of [{ apiUrl: 'https://evil.test' }, { ui_transport_protocol: 2 }, { client_contracts: [] }, { auth_mode: 'future' }]) {
        vi.stubGlobal('fetch', vi.fn(async () => json({ ...config, ...patch })));
        await expect(loadRuntimeConfig()).rejects.toThrow();
    }
    expect(() => parseSessionMetadata({ session_id: 's', generation: 0, access_expires_at: 'bad', refresh_expires_at: 'bad' })).toThrow();
    expect(() => parseWebStatus({ auth_enabled: true, auth_mode: 'device_sessions', protocol_version: 1, web: { phase: 'authenticated', session: null } })).toThrow();
});

it.each([['legacy_password'], ['device_sessions'], 1, null].map(mode => ({ mode })))('rejects non-string configuration mode: $mode', async ({ mode }) => {
    const signal = new AbortController().signal;
    const fetch = vi.fn(async (_request: Request) => json({ ...config, auth_mode: mode }));
    vi.stubGlobal('fetch', fetch);
    await expect(loadRuntimeConfig(signal)).rejects.toThrow('Incompatible application configuration');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toMatchObject({ credentials: 'same-origin', redirect: 'error', cache: 'no-store' });
});

const metadata = { session_id: 'session:confirmed', generation: 0, access_expires_at: '2027-01-01T00:00:00Z', refresh_expires_at: '2027-01-02T00:00:00Z' };

it.each([['anonymous'], ['authenticated'], null, 1].map(phase => ({ phase })))('rejects non-string web-session phase: $phase', ({ phase }) => {
    expect(() => parseWebStatus({ auth_enabled: true, auth_mode: 'device_sessions', protocol_version: 1, web: { phase, session: metadata } }))
        .toThrow('Incompatible application configuration');
});

it('accepts metadata in any key order and preserves authenticated versus anonymous state', () => {
    const { generation, refresh_expires_at, access_expires_at, session_id } = metadata;
    const data = { auth_enabled: true, auth_mode: 'device_sessions', protocol_version: 1 };
    const result = parseWebStatus({ ...data, web: { phase: 'authenticated', session: { generation, refresh_expires_at, access_expires_at, session_id } } });
    expect(result).toEqual({ phase: 'authenticated', session: metadata });
    expect(Object.isFrozen(result.session)).toBe(true);
    expect(parseWebStatus({ ...data, web: { phase: 'anonymous', session: null } })).toEqual({ phase: 'anonymous', session: null });
});

it.each([
    { extra: true }, { generation: -1 }, { generation: 0.5 }, { generation: Number.MAX_SAFE_INTEGER + 1 },
    { session_id: '' }, { session_id: 's'.repeat(81) }, { refresh_expires_at: null }, { refresh_expires_at: 'malformed' },
].map(patch => ({ patch })))('rejects invalid or unexpected metadata fields: $patch', ({ patch }) => {
    expect(() => parseSessionMetadata({ ...metadata, ...patch })).toThrow('Incompatible application configuration');
});
