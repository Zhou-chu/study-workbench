import { expect, it, vi } from 'vitest';
import { createSessionProxy } from '../src/proxy.js';
import { config, origin } from './fixtures.js';

const ready = { auth_enabled: true, message: 'required' };

it('reports caller cancellation during backend readiness without dispatching the save', async () => {
    const controller = new AbortController();
    let entered!: () => void;
    const called = new Promise<void>(resolve => { entered = resolve; });
    const fetcher = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
        entered();
    }));
    const proxy = createSessionProxy(config(), { fetch: fetcher });
    const request = new Request(origin + '/api/notebooks', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Draft notebook' }), signal: controller.signal,
    });
    const pending = proxy.dispatch(request);
    await called;
    controller.abort();
    const response = await pending;
    expect(response.status).toBe(499);
    expect(response.body).toBeNull();
    expect(request.bodyUsed).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toBe(config().internalOrigin + '/api/auth/status');
});

it('keeps a genuine readiness outage distinct from caller cancellation', async () => {
    const fetcher = vi.fn(async () => { throw new Error('fixture unavailable'); });
    const response = await createSessionProxy(config(), { fetch: fetcher }).dispatch(new Request(origin + '/api/notebooks'));
    expect(response.status).toBe(503);
    expect(fetcher).toHaveBeenCalledOnce();
});

it('reports caller cancellation during a regular notebook read without retrying', async () => {
    const controller = new AbortController();
    let entered!: () => void;
    const called = new Promise<void>(resolve => { entered = resolve; });
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
        if (url.endsWith('/api/auth/status'))
            return Promise.resolve(Response.json(ready));
        return new Promise<Response>((_resolve, reject) => {
            init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
            entered();
        });
    });
    const proxy = createSessionProxy(config(), { fetch: fetcher });
    const pending = proxy.dispatch(new Request(origin + '/api/notebooks', { signal: controller.signal }));
    await called;
    controller.abort();
    const response = await pending;
    expect(response.status).toBe(499);
    expect(response.body).toBeNull();
    expect(fetcher.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/api/auth/status', '/api/notebooks']);
});
