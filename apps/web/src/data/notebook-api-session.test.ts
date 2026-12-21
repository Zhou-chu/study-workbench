import { beforeEach, expect, it } from 'vitest';
import { invalidateTurnContext, publishTurnTarget, readTurnContext, type RequestSpec, type WebTransport } from '@study/web-transport';
import { createNotebookApi } from './notebook-api';
import { notebookRows, json } from '../test/notebook-fixtures';
const target = { mode: 'legacy_password' as const, apiBase: 'http://localhost:3000/api', protocol: null };
beforeEach(() => { invalidateTurnContext(); publishTurnTarget(target, true); });
function harness(reply: (request: RequestSpec) => Response | Promise<Response>) { const requests: RequestSpec[] = []; const transport: WebTransport = { send: async (request) => { requests.push(request); return reply(request); } }; return { api: createNotebookApi(transport), requests }; }
it('rejects stale dispatch and late JSON settlement after an epoch retirement', async () => {
    const old = readTurnContext()!;
    let finish!: (value: unknown) => void;
    const response = json([]);
    response.json = () => new Promise(resolve => { finish = resolve; });
    const { api, requests } = harness(() => response);
    const pending = api.list(old);
    void pending.catch(() => { });
    await Promise.resolve();
    invalidateTurnContext();
    if (finish)
        finish(notebookRows);
    await expect(pending).rejects.toThrow();
    await expect(api.list(old)).rejects.toThrow();
    expect(requests).toHaveLength(1);
});

it('does not dispatch a notebook query with an already cancelled observation', async () => {
    const controller = new AbortController();
    const { api, requests } = harness(() => json(notebookRows));
    controller.abort();
    await expect(api.list(readTurnContext()!, controller.signal)).rejects.toMatchObject({ reason: 'aborted' });
    expect(requests).toHaveLength(0);
});

it('discards a notebook response cancelled while waiting for headers without parsing it', async () => {
    const controller = new AbortController();
    const cancelled: string[] = [];
    const response = new Response(new ReadableStream({
        cancel() { cancelled.push('body'); },
    }));
    response.json = async () => { throw new Error('Retired content must not be read'); };
    const { api, requests } = harness(() => {
        controller.abort();
        return response;
    });
    await expect(api.list(readTurnContext()!, controller.signal)).rejects.toMatchObject({ kind: 'retired' });
    expect(requests).toHaveLength(1);
    expect(cancelled).toEqual(['body']);
});
