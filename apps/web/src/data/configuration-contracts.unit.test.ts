import { describe, expect, it } from 'vitest';
import {
    defaultKeys, parseAutoAssign, parseCapabilities, parseContent, parseCredentials, parseDefaults,
    parseDeletion, parseDiscovery, parseMigration, parseModels, parseProviders, parseRegistration,
    parseTest, parseWebSearch, validContent,
} from './configuration-contracts';

const provider = 'ollama';
const credentialId = 'credential:research';
const time = '2026-12-18T00:00:00Z';

describe('model setup receipts', () => {
    it('keeps the first discovery row and distinguishes null and omitted model types', () => {
        const discovered = [
            { name: 'chat', provider, model_type: 'language' },
            { name: 'chat', provider, model_type: 'embedding' },
            { name: 'embedding', provider, model_type: null },
            { name: 'custom', provider },
        ];
        const result = parseDiscovery({ credential_id: credentialId, provider, discovered }, credentialId, provider);
        expect(result.discovered).toEqual([discovered[0], discovered[2], discovered[3]]);
        expect(result.discovered.map(Object.isFrozen)).toEqual([true, true, true]);
        expect(Object.isFrozen(result.discovered)).toBe(true);
        expect(() => parseDiscovery({ credential_id: 'another', provider, discovered }, credentialId, provider))
            .toThrow('Mismatched discovery');
    });

    it('round-trips model identities and preserves an unassigned credential', () => {
        const base = { name: '研究模型', provider, type: 'language', created: time, updated: time };
        const rows = [
            { ...base, id: 'model:custom', credential: credentialId },
            { ...base, id: 'model:built-in', credential: null },
        ];
        expect(parseModels(rows)).toEqual(rows);
        expect(parseModels([])).toEqual([]);
        expect(() => parseModels({ items: rows })).toThrow();
    });

    it('normalizes only the legacy chat default and preserves configured defaults', () => {
        const result = Object.fromEntries(defaultKeys.map(key => [key, null]));
        expect(parseDefaults({ ...result, default_chat_model: '', default_embedding_model: 'model:embedding' }))
            .toEqual({ ...result, default_embedding_model: 'model:embedding' });
        expect(() => parseDefaults({ ...result, default_embedding_model: '' })).toThrow();
    });

    it('separates assigned, skipped and missing setup results', () => {
        const receipt = { assigned: { default_chat_model: 'model:chat' }, skipped: [], missing: ['default_embedding_model'] };
        expect(parseAutoAssign(receipt)).toEqual(receipt);
        expect(() => parseAutoAssign({ ...receipt, missing: ['default_tools_model'] })).toThrow('Unexpected default');
        expect(parseRegistration({ created: 0, existing: 2 })).toEqual({ created: 0, existing: 2 });
        expect(() => parseRegistration({ created: -1, existing: 2 })).toThrow();
    });
});

describe('safe settings metadata for the UI', () => {
    it('distinguishes absent, unset and configured endpoints without retaining raw values', () => {
        const [result] = parseCredentials([{
            id: credentialId, name: 'Local', provider, modalities: ['language'], base_url: 'configured endpoint',
            endpoint_llm: null, project: null, location: null, api_version: null, num_ctx: 0,
            has_api_key: false, model_count: 0, decryption_error: null, created: time, updated: time,
        }]);
        expect(result).toMatchObject({
            id: credentialId, num_ctx: 0, model_count: 0, decryption_problem: false,
            presence: { base_url: 'present', endpoint_llm: 'null', endpoint_embedding: 'absent' },
        });
        expect(JSON.stringify(result)).not.toContain('configured endpoint');
        expect(Object.isFrozen(result!.presence)).toBe(true);
    });

    it('shows provider metadata without adding a docs link when none is available', () => {
        const row = { name: provider, display_name: 'Local models', modalities: ['language'], env_configured: false };
        expect(parseProviders([{ ...row, docs_url: null }, { ...row, docs_url: 'https://example.com/models' }]))
            .toEqual([{ ...row, docs_url: null }, { ...row, docs_url: 'https://example.com/models' }]);
    });

    it('summarizes model checks, removal and migration without opaque result details', () => {
        expect(parseTest({ message: 'Checked', success: true, details: 'Timing metadata' }))
            .toEqual({ success: true, details_present: true });
        expect(parseTest({ message: 'Checked', success: false, details: null }))
            .toEqual({ success: false, details_present: false });
        expect(parseDeletion({ message: 'Removed', deleted_models: 3 }, true)).toEqual({ deleted_models: 3 });
        expect(parseDeletion({ message: 'Removed' }, false)).toEqual({});
        expect(parseMigration({ migrated: ['A'], skipped: ['B', 'C'], not_configured: [], errors: [{ item: 'D' }] }))
            .toEqual({ migrated: 1, skipped: 2, not_configured: 0, errors: 1 });
    });

    it('retains false and null settings without treating them as omitted values', () => {
        expect(parseContent({ docling_ocr: false, default_embedding_option: null, unrelated: 12 }))
            .toEqual({ docling_ocr: false, default_embedding_option: null });
        expect(() => parseContent({ docling_ocr: 'false' })).toThrow('Invalid content setting');
        expect(validContent('docling_ocr', false)).toBe(true);
        expect(validContent('default_embedding_option', 'sometimes')).toBe(false);
        const flags = { docling_available: false, crawl4ai_available: true, crawl4ai_remote_configured: false };
        expect(parseCapabilities(flags)).toEqual(flags);
    });

    it('distinguishes an available trial from a configured provider', () => {
        const status = { provider: 'firecrawl', externally_verified: false, automatic_paid_fallback: false, max_results: 0 };
        expect(parseWebSearch({
            ...status, state: 'available', configured: false, access_mode: 'trial',
            trial_limits: { scope: 'server_ip', period: 'daily', numeric_caps_published: false },
        })).toEqual({ state: 'available', configured: false, access_mode: 'trial', trial: true });
        expect(parseWebSearch({ ...status, state: 'available', configured: true, access_mode: null, trial_limits: null }))
            .toEqual({ state: 'available', configured: true, access_mode: null, trial: false });
    });
});
