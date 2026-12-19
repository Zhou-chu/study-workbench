import { expect, it, vi } from 'vitest';
import { readAskStream, askEvent } from './global-ask-stream';
it.each([{}, { type: 'complete' }, { type: 'complete', final_answer: 3 }, { type: 'strategy', reasoning: 'x', searches: [{ term: 'x' }] }, { type: 'error' }, { type: 'unknown' }])('rejects invalid Ask frame %#', v => expect(() => askEvent(v)).toThrow());
it('zero disables idle observation timeout and abort cancels/releases the reader', async () => {
    let c!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn(), signal = new AbortController(), body = new ReadableStream<Uint8Array>({ start(v) { c = v; }, cancel }), accepted: unknown[] = [];
    vi.useFakeTimers();
    try {
        const promise = readAskStream(new Response(body, { headers: { 'content-type': 'text/event-stream' } }), signal.signal, v => accepted.push(v), 0);
        await vi.advanceTimersByTimeAsync(700000);
        expect(cancel).not.toHaveBeenCalled();
        c.enqueue(new TextEncoder().encode('data: {"type":"complete","final_answer":null}\n\n'));
        await promise;
        expect(accepted).toEqual([{ type: 'complete', final_answer: null }]);
        expect(cancel).toHaveBeenCalledOnce();
        expect(body.locked).toBe(false);
    }
    finally {
        vi.useRealTimers();
    }
});
it.each(['data: {broken}\n\n', 'data: {"type":"complete"}\n\n', '', ':comment\n\n'])('invalid or absent terminal rejects and releases %#', async (data) => {
    const response = new Response(data, { headers: { 'content-type': 'text/event-stream' } });
    await expect(readAskStream(response, new AbortController().signal, () => { })).rejects.toThrow();
    expect(response.body?.locked).toBe(false);
});
it('configured zero preserves the disabled watchdog budget for the mounted reader default', async () => {
    let c!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn(), body = new ReadableStream<Uint8Array>({ start(v) { c = v; }, cancel });
    vi.stubEnv('VITE_API_TIMEOUT_MS', '0');
    vi.useFakeTimers();
    try {
        const result = readAskStream(new Response(body, { headers: { 'content-type': 'text/event-stream' } }), new AbortController().signal, () => { }).then(() => true, () => false);
        await vi.advanceTimersByTimeAsync(700000);
        expect(cancel).not.toHaveBeenCalled();
        c.enqueue(new TextEncoder().encode('data: {"type":"complete","final_answer":null}\n\n'));
        expect(await result).toBe(true);
    }
    finally {
        vi.useRealTimers();
        vi.unstubAllEnvs();
    }
});

it('projects each documented successful event and the ordinary error receipt', () => {
    const events = [
        { type: 'strategy', reasoning: 'Search the library', searches: [{ term: 'energy', instructions: 'Find sources' }] },
        { type: 'answer', content: 'Source summary' },
        { type: 'final_answer', content: 'Final summary' },
        { type: 'complete', final_answer: 'Final summary' },
        { type: 'error', message: 'Service unavailable' },
    ];
    for (const event of events) expect(askEvent(event)).toEqual(event);
});

it('reads ordinary fragmented UTF-8 frames, ignores comments and stops after completion', async () => {
    const bytes = new TextEncoder().encode(': keepalive\r\n\r\ndata: {"type":"answer","content":"能源"}\r\n\r\ndata: {"type":"complete","final_answer":"能源"}\r\n\r\n');
    const body = new ReadableStream<Uint8Array>({ start(controller) {
        for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.slice(i, i + 2));
        controller.close();
    } });
    const received: unknown[] = [];
    await readAskStream(new Response(body, { headers: { 'content-type': 'Text/Event-Stream; charset=utf-8' } }), new AbortController().signal, event => received.push(event), 0);
    expect(received).toEqual([{ type: 'answer', content: '能源' }, { type: 'complete', final_answer: '能源' }]);
    expect(body.locked).toBe(false);
});

it('reports a normal non-stream response without creating an answer', async () => {
    const accept = vi.fn();
    await expect(readAskStream(new Response('Service unavailable', { headers: { 'content-type': 'text/plain' } }), new AbortController().signal, accept, 0)).rejects.toThrow('Invalid Ask stream');
    expect(accept).not.toHaveBeenCalled();
});

it('restarts the Ask idle timer on progress, then releases the reader if the stream stalls', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(value) { controller = value; }, cancel });
    const accept = vi.fn();
    vi.useFakeTimers();
    try {
        const signal = new AbortController().signal;
        const response = new Response(body, { headers: { 'content-type': 'text/event-stream' } });
        const result = readAskStream(response, signal, accept, 100).catch(error => error);
        await vi.advanceTimersByTimeAsync(60);
        controller.enqueue(new TextEncoder().encode('data: {"type":"answer","content":"Partial answer"}\n\n'));
        await vi.advanceTimersByTimeAsync(50);
        expect(accept).toHaveBeenCalledExactlyOnceWith({ type: 'answer', content: 'Partial answer' });
        expect(cancel).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(50);
        expect(await result).toEqual(new Error('Observation stopped'));
        expect(cancel).toHaveBeenCalledOnce();
        expect(body.locked).toBe(false);
    } finally {
        vi.useRealTimers();
    }
});
