import { expect, it } from 'vitest';
import { matchBrowserApiRoute, proxyRequestHeaders } from '../../../packages/session-core/src/proxy-route-policy.js';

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
