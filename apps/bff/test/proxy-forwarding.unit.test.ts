import { expect, it, vi } from 'vitest';
import {
    matchBrowserApiRoute, observeProxyResourceError, proxyAuthOutcomeResponse,
    proxyRequestHeaders, proxyUpstreamError, readProxyJson,
} from '../../../packages/session-core/src/proxy-route-policy.js';

it('preserves range and cache validators for a notebook source download', () => {
    const path = '/api/sources/source-1/download';
    const request = new Request('https://notebook.example' + path, {
        headers: { Range: 'bytes=0-1023', 'If-None-Match': '"source-v2"', 'Accept': 'application/pdf' },
    });
    const route = matchBrowserApiRoute('GET', path, 'split')!;
    const headers = proxyRequestHeaders(request, route);
    expect(headers.get('range')).toBe('bytes=0-1023');
    expect(headers.get('if-none-match')).toBe('"source-v2"');
    expect(headers.get('accept')).toBe('application/pdf');
    expect(headers.get('accept-encoding')).toBe('identity');
});

it('requests event-stream for Ask and does not forward download validators', () => {
    const path = '/api/search/ask';
    const request = new Request('https://notebook.example' + path, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Content-Length': '2', 'If-None-Match': '"source-v2"' },
        body: '{}',
    });
    const route = matchBrowserApiRoute('POST', path, 'legacy')!;
    const headers = proxyRequestHeaders(request, route);
    expect(headers.get('accept')).toBe('text/event-stream');
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('content-length')).toBe('2');
    expect(headers.get('if-none-match')).toBeNull();
    expect(request.bodyUsed).toBe(false);
});


it('serializes a confirmed browser session and communicates a refresh in progress', async () => {
    const metadata = { session_state: 'ready' };
    const confirmed = proxyAuthOutcomeResponse({ kind: 'confirmed', metadata });
    expect(confirmed.status).toBe(200);
    expect(confirmed.headers.get('cache-control')).toBe('no-store');
    expect(await confirmed.json()).toEqual(metadata);

    const busy = proxyAuthOutcomeResponse({ kind: 'busy' });
    expect(busy.status).toBe(429);
    expect(busy.headers.get('retry-after')).toBe('1');
    expect(await busy.json()).toMatchObject({ error: { code: 'AUTH_BUSY' } });

    const expired = proxyAuthOutcomeResponse({ kind: 'refresh-needed', metadata });
    expect(expired.status).toBe(401);
    expect(expired.headers.get('www-authenticate')).toBe('Bearer');
    expect(await expired.json()).toMatchObject({ error: { code: 'ACCESS_EXPIRED' } });
});

it('retains retry timing on ordinary upstream busy and unavailable responses', async () => {
    const busy = Response.json({ error: { code: 'AUTH_BUSY' } }, {
        status: 429, headers: { 'retry-after': '7' },
    });
    await expect(proxyUpstreamError(busy, readProxyJson)).resolves.toEqual(['AUTH_BUSY', 429, 7]);
    const unavailable = new Response('Service temporarily offline', {
        status: 503, headers: { 'retry-after': '120' },
    });
    await expect(proxyUpstreamError(unavailable, readProxyJson)).resolves.toEqual(['AUTH_UNAVAILABLE', 503, 60]);
});

it('observes ordinary session expiry while replaying all bytes to the browser', async () => {
    const original = JSON.stringify({ error: { code: 'ACCESS_EXPIRED', message: '会话过期' } });
    const bytes = new TextEncoder().encode(original);
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(bytes.slice(0, -4));
            controller.enqueue(bytes.slice(-4));
            controller.close();
        },
    });
    const observer = vi.fn();
    const response = new Response(body, { status: 401, headers: { 'content-type': 'application/json; charset=utf-8' } });
    const replay = await observeProxyResourceError(response, 1024, observer);
    expect(observer).toHaveBeenCalledExactlyOnceWith('ACCESS_EXPIRED');
    expect(await new Response(replay).text()).toBe(original);
    expect(body.locked).toBe(false);
});

it('passes ordinary streaming search results through without reading them first', async () => {
    const response = new Response('data: complete\n\n', {
        headers: { 'content-type': 'text/event-stream' },
    });
    const observer = vi.fn();
    const body = await observeProxyResourceError(response, 1024, observer);
    expect(body).toBe(response.body);
    expect(response.bodyUsed).toBe(false);
    expect(await new Response(body).text()).toBe('data: complete\n\n');
    expect(observer).not.toHaveBeenCalled();
});
