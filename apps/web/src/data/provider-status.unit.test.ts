import { describe, expect, it } from 'vitest';
import { parseProviderStatus } from './provider-status';

describe('provider status presentation', () => {
    it('retains the connected account metadata and remaining quota', () => {
        const input = { state: 'connected', account_label: 'Personal', last_verified_at: '2026-11-30T08:00:00Z', quota: 12 };
        const result = parseProviderStatus(input);
        expect(result).toEqual(input);
        expect(Object.isFrozen(result)).toBe(true);
        expect(result).not.toBe(input);
    });

    it('distinguishes unavailable metadata from omitted metadata', () => {
        expect(parseProviderStatus({ state: 'waiting', reason: null, account_label: null, last_verified_at: null, quota: null }))
            .toEqual({ state: 'waiting', reason: null, account_label: null, last_verified_at: null, quota: null });
        expect(parseProviderStatus({ state: 'waiting' })).toEqual({ state: 'waiting' });
    });

    it('preserves the reason code for an expired connection', () => {
        expect(parseProviderStatus({ state: 'expired', reason: 'LOGIN_REQUIRED Please reconnect' }))
            .toEqual({ state: 'expired', reason: 'LOGIN_REQUIRED' });
    });

    it.each([0, 1, 100])('represents a remaining quota of %s', quota => {
        expect(parseProviderStatus({ state: 'connected', quota }).quota).toBe(quota);
    });

    it.each([null, {}, { state: '' }, { state: 5 }, { state: 'connected', quota: 1.5 }])('rejects incomplete or malformed ordinary provider metadata: %j', value => {
        expect(() => parseProviderStatus(value)).toThrow('Invalid provider metadata');
    });
});
