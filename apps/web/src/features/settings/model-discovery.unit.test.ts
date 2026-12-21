import { expect, it } from 'vitest';
import { discoveryOptions, registrationModels, toggleDiscoveredNames } from './model-discovery';
import type { DiscoverySelection } from './configuration-store';

const base: DiscoverySelection = {
    value: {
        credential_id: 'credential:one', provider: 'deepseek',
        discovered: [
            { name: 'DeepSeek-Chat', provider: 'deepseek' },
            { name: 'deepseek-chat', provider: 'deepseek' },
            { name: 'DeepSeek-Reasoner', provider: 'deepseek' },
        ],
    },
    credentialRevision: 1, type: 'language', search: '', selected: [], custom: false,
};

it('filters discovered names case-insensitively and never offers a case variant as a manual model', () => {
    expect(discoveryOptions(null)).toEqual({ filtered: [], customName: null });
    expect(discoveryOptions({ ...base, search: 'CHAT' }).filtered.map(model => model.name))
        .toEqual(['DeepSeek-Chat', 'deepseek-chat']);
    expect(discoveryOptions({ ...base, search: '  DEEPSEEK-CHAT  ' }).customName).toBeNull();
    expect(discoveryOptions({ ...base, search: '  My-Model  ' }).customName).toBe('My-Model');
    expect(discoveryOptions({ ...base, search: '   ' }).customName).toBeNull();
});

it('finds an existing model copied with surrounding whitespace', () => {
    const result = discoveryOptions({ ...base, search: '  DEEPSEEK-REASONER\n' });
    expect(result.filtered.map(model => model.name)).toEqual(['DeepSeek-Reasoner']);
    expect(result.customName).toBeNull();
});

it('toggles only filtered names and preserves selections outside the filter', () => {
    expect(toggleDiscoveredNames(['a', 'hidden'], ['a', 'b', 'b'])).toEqual(['a', 'hidden', 'b']);
    expect(toggleDiscoveredNames(['a', 'b', 'hidden'], ['a', 'b'])).toEqual(['hidden']);
    expect(toggleDiscoveredNames(['hidden'], [])).toEqual(['hidden']);
});

it('registers current selected names once and a new manual name only when explicitly selected', () => {
    const selected = { ...base, selected: ['DeepSeek-Chat', 'deepseek-chat', 'removed'], search: '  My-Model  ' };
    const chat = { name: 'DeepSeek-Chat', provider: 'deepseek', model_type: 'language' };
    expect(registrationModels(selected, 'deepseek', 'language')).toEqual([chat]);
    expect(registrationModels({ ...selected, custom: true }, 'deepseek', 'language')).toEqual([
        chat, { name: 'My-Model', provider: 'deepseek', model_type: 'language' },
    ]);
    expect(registrationModels({ ...selected, search: ' DEEPSEEK-CHAT ', custom: true }, 'deepseek', 'language')).toEqual([chat]);
    expect(registrationModels(base, 'deepseek', 'language')).toEqual([]);
});
