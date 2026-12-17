import { expect, it, vi } from 'vitest';
import { readSourceStream } from './source-chat-stream';
import { session, messages, indicators, ownsSession, parentId, parentKey, emptyContext } from '../../data/native-chat';
import { nativeSession, sourceSession, stream } from '../../test/classic-fixtures';
it.each([undefined, null])('preserves omitted/null native metadata %s without inventing timestamps or model defaults', value => {
    const parsed = session({ ...nativeSession, model_override: value, message_count: value, messages: [{ id: 'msg_0', type: 'unknown', content: 'Opaque', timestamp: value }] }, { kind: 'notebook', notebookId: 'n' }, nativeSession.id, true);
    expect(parsed.model_override).toBe(value);
    expect(parsed.message_count).toBe(value);
    expect(parsed.messages?.[0]?.timestamp).toBe(value);
});
it('rejects malformed native identities, foreign source parents and unsupported event structures', () => {
    expect(() => session({ ...sourceSession, source_id: 'source:other' }, { kind: 'source', sourceId: 'source:alpha:full' }, sourceSession.id)).toThrow();
    expect(ownsSession({ kind: 'notebook', notebookId: 'n' }, session({ ...nativeSession, notebook_id: null }, { kind: 'notebook', notebookId: 'n' }))).toBe(false);
    for (const value of [null, {}, [{ id: null, type: 'ai', content: 'x' }], [{ id: 'a/b', type: 'ai', content: 'x' }], [{ id: 'one', type: 'ai', content: 42 }]])
        expect(() => messages(value)).toThrow();
    expect(() => indicators({ sources: null, notes: [], insights: [] })).toThrow();
});
it.each([new Response(null, { headers: { 'content-type': 'text/event-stream' } }), new Response('data: {}\n\n', { headers: { 'content-type': 'text/html' } }), stream({ type: 'future' }), stream({ type: 'ai_message', content: 5 }), stream({ type: 'ai_message', content: 'x', timestamp: 42 }, { type: 'complete' }), stream({ type: 'context_indicators', data: { sources: [], notes: null, insights: [] } })])('fails closed on malformed source producer response', async (response) => {
    await expect(readSourceStream(response, new AbortController().signal, () => { })).rejects.toThrow();
});
it('does not read or accept later events after explicit complete and cancels the reader', async () => {
    const cancel = vi.fn(), seen: unknown[] = [];
    const response = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"type":"complete"}\n\ndata: {"type":"ai_message","content":"late"}\n\n')); }, cancel }), { headers: { 'content-type': 'text/event-stream' } });
    await readSourceStream(response, new AbortController().signal, e => seen.push(e));
    expect(seen).toEqual([{ type: 'complete' }]);
    expect(cancel).toHaveBeenCalledOnce();
});

it('delivers whole user and assistant messages and source indicators in order across fragmented UTF-8', async () => {
    const events = [
        { type: 'user_message', content: '电力系统' },
        { type: 'context_indicators', data: { sources: ['lecture'], notes: ['summary'], insights: ['definition'] } },
        { type: 'ai_message', content: '能源规划' },
        { type: 'complete' },
    ];
    const bytes = new TextEncoder().encode(': keepalive\r\n\r\n' + events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join(''));
    const body = new ReadableStream<Uint8Array>({ start(controller) {
        for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.slice(i, i + 2));
        controller.close();
    } });
    const received: unknown[] = [];
    await readSourceStream(new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }), new AbortController().signal, event => received.push(event));
    expect(received).toEqual(events);
    expect(body.locked).toBe(false);
});

it('does not mark an interrupted source answer as completed', async () => {
    const response = stream({ type: 'ai_message', content: 'Partial answer' });
    const received: unknown[] = [];
    await expect(readSourceStream(response, new AbortController().signal, event => received.push(event))).rejects.toThrow('Incomplete source stream');
    expect(received).toEqual([{ type: 'ai_message', content: 'Partial answer' }]);
    expect(response.body?.locked).toBe(false);
});

it('reports a source service error and releases the stream', async () => {
    const response = stream({ type: 'error', message: 'Service unavailable' });
    const accept = vi.fn();
    await expect(readSourceStream(response, new AbortController().signal, accept)).rejects.toThrow('Source stream failed');
    expect(accept).not.toHaveBeenCalled();
    expect(response.body?.locked).toBe(false);
});

it('preserves ordinary conversation metadata and history in a notebook detail', () => {
    const parent = { kind: 'notebook' as const, notebookId: 'notebook:study' };
    const input = { ...nativeSession, notebook_id: parent.notebookId, model_override: 'model:study', message_count: 2,
        messages: [{ id: 'msg_1', type: 'human', content: 'Question', timestamp: '2026-12-05T00:00:00Z' },
            { id: 'msg_2', type: 'ai', content: 'Answer', timestamp: null }],
        context_indicators: { sources: ['lecture'], notes: ['summary'], insights: ['definition'] } };
    const detail = session(input, parent, input.id, true);
    expect(detail).toMatchObject({ notebook_id: parent.notebookId, model_override: 'model:study', message_count: 2,
        messages: input.messages, context_indicators: input.context_indicators });
    expect(ownsSession(parent, detail)).toBe(true);
    expect(session(input, parent).messages).toBeUndefined();
});
it('distinguishes source and notebook keys and represents empty context without sharing mutable selections', () => {
    const notebook = { kind: 'notebook' as const, notebookId: 'study' };
    const source = { kind: 'source' as const, sourceId: 'study' };
    expect(parentId(notebook)).toBe('study');
    expect(parentId(source)).toBe('study');
    expect(parentKey(notebook)).not.toBe(parentKey(source));
    const context = emptyContext();
    context.sources.lecture = 'full content';
    expect(emptyContext()).toEqual({ sources: {}, notes: {} });
});
it('keeps empty source session history and a null indicator receipt explicit', () => {
    const parent = { kind: 'source' as const, sourceId: sourceSession.source_id };
    const detail = session({ ...sourceSession, messages: [], message_count: 0, context_indicators: null }, parent, sourceSession.id, true);
    expect(detail).toMatchObject({ messages: [], message_count: 0, context_indicators: null });
    expect(ownsSession(parent, detail)).toBe(true);
});

it('cancels an ongoing source observation when the reader switches conversations', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const seen = vi.fn();
    const promise = readSourceStream(new Response(body, { headers: { 'content-type': 'text/event-stream' } }), controller.signal, seen);
    controller.abort();
    await expect(promise).rejects.toThrow('Observation stopped');
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(seen).not.toHaveBeenCalled();
});
it('accepts a normal multiline event and preserves message order', async () => {
    const response = new Response('data: {"type":"ai_message",\ndata: "content":"Study summary","timestamp":"2026-12-09"}\n\ndata: {"type":"complete"}\n\n', { headers: { 'content-type': 'text/event-stream' } });
    const received: unknown[] = [];
    await readSourceStream(response, new AbortController().signal, event => received.push(event));
    expect(received).toEqual([{ type: 'ai_message', content: 'Study summary' }, { type: 'complete' }]);
    expect(response.body?.locked).toBe(false);
});

it('accepts the source-answer media type with case-insensitive type and optional parameters', async () => {
    const response = new Response('data: {"type":"complete"}\n\n', {
        headers: { 'content-type': 'Text/Event-Stream ; charset=UTF-8' },
    });
    const accept = vi.fn();
    await readSourceStream(response, new AbortController().signal, accept);
    expect(accept).toHaveBeenCalledExactlyOnceWith({ type: 'complete' });
});

it('does not process an ordinary non-stream response as a source answer', async () => {
    const response = new Response('data: {"type":"complete"}\n\n', {
        headers: { 'content-type': 'text/plain; title="text/event-stream"' },
    });
    const accept = vi.fn();
    await expect(readSourceStream(response, new AbortController().signal, accept)).rejects.toThrow('Invalid source stream');
    expect(accept).not.toHaveBeenCalled();
});

it('accepts the same complete source answer whether the transport coalesces frames or not', async () => {
    const content = 's'.repeat(4 * 1024 * 1024);
    const frames = [
        'data: ' + JSON.stringify({ type: 'user_message', content }) + '\n\n',
        'data: ' + JSON.stringify({ type: 'ai_message', content }) + '\n\n',
        'data: {"type":"complete"}\n\n',
    ];
    for (const chunks of [frames, [frames.join('')]]) {
        const body = new ReadableStream<Uint8Array>({ start(controller) {
            const encoder = new TextEncoder();
            for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
            controller.close();
        } });
        const received: Array<[string, number]> = [];
        await readSourceStream(new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
            new AbortController().signal, event => received.push([event.type, 'content' in event ? event.content.length : 0]));
        expect(received).toEqual([['user_message', content.length], ['ai_message', content.length], ['complete', 0]]);
        expect(body.locked).toBe(false);
    }
});

it('still rejects an individual source event beyond the frame limit and releases the reader', async () => {
    const content = 's'.repeat(8 * 1024 * 1024);
    const response = stream({ type: 'ai_message', content }, { type: 'complete' });
    const accept = vi.fn();
    await expect(readSourceStream(response, new AbortController().signal, accept)).rejects.toThrow('Invalid source stream');
    expect(accept).not.toHaveBeenCalled();
    expect(response.body?.locked).toBe(false);
});

it.each(['complete', 'abort'] as const)('settles %s without waiting for transport cancellation to finish', async mode => {
    let finishCleanup!: () => void;
    const cleanup = new Promise<void>(resolve => { finishCleanup = resolve; });
    const cancel = vi.fn(() => cleanup);
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            if (mode === 'complete') controller.enqueue(new TextEncoder().encode('data: {"type":"complete"}\n\n'));
        },
        cancel,
    });
    const controller = new AbortController(), accept = vi.fn();
    const settled = readSourceStream(new Response(body, { headers: { 'content-type': 'text/event-stream' } }), controller.signal, accept)
        .then(() => 'complete', (error: Error) => error.message);
    if (mode === 'abort') controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const deadline = new Promise<string>(resolve => { timer = setTimeout(() => resolve('waiting for cleanup'), 100); });
        expect(await Promise.race([settled, deadline])).toBe(mode === 'complete' ? 'complete' : 'Observation stopped');
        expect(cancel).toHaveBeenCalledOnce();
        expect(body.locked).toBe(false);
        if (mode === 'complete') expect(accept).toHaveBeenCalledExactlyOnceWith({ type: 'complete' });
        else expect(accept).not.toHaveBeenCalled();
    } finally {
        clearTimeout(timer);
        finishCleanup();
        await settled;
    }
});
