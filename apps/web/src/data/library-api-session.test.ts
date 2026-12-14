import { expect, it, vi } from 'vitest';
import { sessionCoordinator } from '@study/web-transport';
import { createLibraryApi } from './library-api';
import { sourceContext } from '../test/source-fixtures';
import { legacySource, sourceDetail } from '../test/library-fixtures';
import { json } from '../test/notebook-fixtures';
it('fences a delayed JSON body across session generation changes', async () => {
    const c = sourceContext();
    let finish!: (v: unknown) => void;
    const response = json(sourceDetail);
    vi.spyOn(response, 'json').mockImplementation(() => new Promise(resolve => finish = resolve));
    const api = createLibraryApi({ send: async () => response }), promise = api.sources.get(legacySource.id, c);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    sessionCoordinator.confirmed();
    finish(sourceDetail);
    await expect(promise).rejects.toMatchObject({ kind: 'retired' });
});

it('ignores an unreadable library response if its request already belongs to a retired session', async () => {
    const context = sourceContext();
    let start!: () => void, fail!: (error: Error) => void;
    const reading = new Promise<void>(resolve => { start = resolve; });
    const response = json(sourceDetail);
    vi.spyOn(response, 'json').mockImplementation(() => {
        start();
        return new Promise((_resolve, reject) => { fail = reject; });
    });
    const api = createLibraryApi({send: async () => response});
    const request = api.sources.get(legacySource.id, context);
    const expected = expect(request).rejects.toMatchObject({kind:'retired'});
    await reading;
    sessionCoordinator.confirmed();
    fail(new SyntaxError('response ended'));
    await expected;
});

it('reports malformed JSON as invalid when the library request is still current', async () => {
    const api = createLibraryApi({send: async () => new Response('invalid fixture')});
    await expect(api.sources.get(legacySource.id, sourceContext())).rejects.toMatchObject({kind:'invalid'});
});
