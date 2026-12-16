import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBffHandler, createBffServer } from '../src/server.js';
import { getWebSessionConfig, validateBffConfig } from '../src/config.js';
import { config } from './fixtures.js';

for (const mode of ['legacy_password', 'device_sessions'] as const) {
    describe(mode, () => {
        it.each([null, '', 'https://x.example/', 'https://x.example,https://y.example', 'http://localhost:3000'])('rejects invalid trusted config before readiness %s', publicOrigin => { const cfg = { ...config(mode), publicOrigin } as ReturnType<typeof config>; expect(() => createBffHandler(cfg)).toThrow('AUTH_UNAVAILABLE'); expect(() => createBffServer(cfg)).toThrow('AUTH_UNAVAILABLE'); });
    });
}

it('requires explicit trusted legacy origin from environment without header inference', () => { vi.stubEnv('STUDY_WORKBENCH_AUTH_MODE', 'legacy_password'); vi.stubEnv('STUDY_WORKBENCH_WEB_ORIGIN', undefined); expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE'); vi.unstubAllEnvs(); });

describe('operator-configured web sessions', () => {
    beforeEach(() => {
        vi.stubEnv('NODE_ENV', 'test');
        vi.stubEnv('STUDY_WORKBENCH_AUTH_MODE', undefined);
        vi.stubEnv('STUDY_WORKBENCH_WEB_ORIGIN', 'https://study.example');
        vi.stubEnv('STUDY_WORKBENCH_AUTH_ORIGINS', undefined);
        vi.stubEnv('STUDY_WORKBENCH_WEB_NATIVE_PASSTHROUGH', undefined);
        vi.stubEnv('STUDY_WORKBENCH_WEB_ALLOW_INSECURE_LOOPBACK', undefined);
        vi.stubEnv('INTERNAL_API_URL', 'http://api.example:5055/');
    });

    afterEach(() => vi.unstubAllEnvs());

    it('defaults to legacy sessions with a secure cookie and a canonical API origin', () => {
        expect(getWebSessionConfig()).toEqual({
            mode: 'legacy_password',
            publicOrigin: 'https://study.example',
            internalOrigin: 'http://api.example:5055',
            cookieName: '__Host-sw-session',
            secure: true,
            nativePassthrough: false,
            webSessionProtocol: null,
        });
    });

    it('enables device sessions for the explicitly listed public origin', () => {
        vi.stubEnv('STUDY_WORKBENCH_AUTH_MODE', 'device_sessions');
        vi.stubEnv('STUDY_WORKBENCH_AUTH_ORIGINS', ' https://other.example, https://study.example, ');
        vi.stubEnv('STUDY_WORKBENCH_WEB_NATIVE_PASSTHROUGH', 'true');

        expect(getWebSessionConfig()).toMatchObject({
            mode: 'device_sessions',
            publicOrigin: 'https://study.example',
            webSessionProtocol: 'bff-memory-v1',
            nativePassthrough: true,
        });
    });

    it('rejects device-session configuration missing the intended origin', () => {
        vi.stubEnv('STUDY_WORKBENCH_AUTH_MODE', 'device_sessions');
        vi.stubEnv('STUDY_WORKBENCH_AUTH_ORIGINS', 'https://other.example');
        expect(() => getWebSessionConfig()).toThrow('AUTH_UNAVAILABLE');
    });

    it.each(['127.0.0.1', '[::1]'])('supports explicit development loopback on %s', host => {
        vi.stubEnv('STUDY_WORKBENCH_WEB_ORIGIN', `http://${host}:3000`);
        vi.stubEnv('STUDY_WORKBENCH_WEB_ALLOW_INSECURE_LOOPBACK', 'true');
        expect(getWebSessionConfig()).toMatchObject({ cookieName: 'sw-session', secure: false });
    });

    it('takes an immutable snapshot of caller configuration', () => {
        const input = getWebSessionConfig();
        const validated = validateBffConfig(input);
        input.internalOrigin = 'http://another-api.example:5055';
        expect(Object.isFrozen(validated)).toBe(true);
        expect(validated.internalOrigin).toBe('http://api.example:5055');
    });
});
