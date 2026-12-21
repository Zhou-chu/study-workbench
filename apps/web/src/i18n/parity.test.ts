import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { configurationMessages } from './configuration-messages';
import { globalMessages } from './global-messages';
import { libraryMessages } from './library-messages';
import { nativeMessages } from './native-messages';
import { transformationMessages } from './transformation-messages';
import { resources as canonicalResources, languages as canonicalLanguages } from '../../../../frontend/src/lib/locales';
import { resources, languages, shellMessages, sessionMessages, notebookMessages, sourceMessages, chatMessages } from './index';
const codes = ['zh-CN', 'en-US', 'zh-TW', 'pt-BR', 'ja-JP', 'it-IT', 'fr-FR', 'ru-RU', 'bn-IN', 'ca-ES', 'es-ES', 'de-DE', 'pl-PL', 'tr-TR'];
function leaves(value: unknown, prefix = ''): Record<string, string> { const out: Record<string, string> = {}; if (value && typeof value === 'object')
    for (const [key, child] of Object.entries(value)) {
        const name = prefix + key;
        if (typeof child === 'string')
            out[name] = child;
        else
            Object.assign(out, leaves(child, name + '.'));
    } ; return out; }
it('uses the canonical resources and language registry without a SPA copy', () => {
    expect(resources).toBe(canonicalResources);
    expect(languages).toBe(canonicalLanguages);
});
it('migrates all registry languages and complete legacy keysets', () => {
    expect(Object.keys(resources).sort()).toEqual([...codes].sort());
    expect(languages).toHaveLength(14);
    const reference = Object.keys(leaves(resources['en-US'])).sort();
    // Three read-only source-status labels extend the canonical legacy catalog.
    expect(reference).toHaveLength(1407);
    for (const key of ['sourceProcessingUnknown', 'sourceSubmissionUnresolved', 'checkSourceStatus'])
        expect(reference).toContain('translation.workbench.' + key);
    expect(reference).not.toContain('translation.podcasts.podcastTaskStarted');
    expect(reference).toContain('translation.advanced.rebuild.canceled');
    for (const code of codes)
        expect(Object.keys(leaves(resources[code as keyof typeof resources])).sort(), code).toEqual(reference);
});
it('provides translated shell messages and matching interpolation without fallback', () => {
    const reference = leaves(shellMessages['en-US']);
    expect(Object.keys(reference).length).toBeGreaterThan(15);
    for (const code of codes) {
        const messages = leaves(shellMessages[code as keyof typeof shellMessages]);
        expect(Object.keys(messages).sort(), code).toEqual(Object.keys(reference).sort());
        for (const [key, value] of Object.entries(reference)) {
            expect(messages[key]?.trim(), `${code}.${key}`).toBeTruthy();
            expect(messages[key]?.match(/\{\{\w+\}\}/g) || []).toEqual(value.match(/\{\{\w+\}\}/g) || []);
        }
    }
});

it('provides every authentication/navigation label in all fourteen languages explicitly',()=>{
 const reference=Object.keys(sessionMessages['en-US']).sort();
 for(const code of codes){const messages=sessionMessages[code as keyof typeof sessionMessages];expect(Object.keys(messages).sort()).toEqual(reference);for(const value of Object.values(messages))expect(value.trim()).not.toBe('');}
});


// Freeze the complete locale-to-message mapping during the storage refactor, not only key parity.
it('preserves the reviewed shell/session copy and the shared workspace notice in all languages', () => {
    const sorted = <V>(record: Record<string, V>) =>
        Object.fromEntries(Object.entries(record).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    const normalize = (catalog: Record<string, Record<string, string>>) =>
        sorted(Object.fromEntries(Object.entries(catalog).map(([locale, messages]) => [locale, sorted(messages)])));
    const digest = createHash('sha256').update(JSON.stringify([normalize(sessionMessages), normalize(shellMessages)])).digest('hex');
    expect(digest).toBe('ad2d30a43a1dfe24fa7f7a0f152541213429e3a91409a0249eb398d776e68e83');
    for (const code of Object.keys(sessionMessages) as (keyof typeof sessionMessages)[])
        expect(sessionMessages[code].studyNotice).toBe(shellMessages[code].previewNotice);
});

it('provides every notebook integration label explicitly in all fourteen languages',()=>{const keys=Object.keys(notebookMessages['en-US']).sort();for(const code of codes){const messages=notebookMessages[code as keyof typeof notebookMessages];expect(Object.keys(messages).sort()).toEqual(keys);for(const value of Object.values(messages))expect(value.trim()).not.toBe('');}});

it('provides every source safety and operation label in all fourteen languages',()=>{const keys=Object.keys(sourceMessages['en-US']).sort();for(const code of codes){const messages=sourceMessages[code as keyof typeof sourceMessages];expect(Object.keys(messages).sort()).toEqual(keys);for(const value of Object.values(messages))expect(value.trim()).not.toBe('');}});

it('provides explicit conversation limits and recovery copy in every locale',()=>{const keys=Object.keys(chatMessages['en-US']).sort();expect(Object.keys(chatMessages).sort()).toEqual([...codes].sort());for(const code of codes){const messages=chatMessages[code as keyof typeof chatMessages];expect(Object.keys(messages).sort()).toEqual(keys);for(const value of Object.values(messages))expect(value.trim()).not.toBe('');}});

import { readerMessages } from './reader-messages';
it('provides every reader integrity and historical-version label in all fourteen locales',()=>{expect(Object.keys(readerMessages).sort()).toEqual([...codes].sort());for(const row of Object.values(readerMessages)){expect(Object.keys(row).sort()).toEqual(['invalid','retired','savePosition','unavailable','unsaved']);for(const value of Object.values(row))expect(value.trim()).not.toBe('');}});

import { studioMessages } from './studio-messages';
it('provides explicit Studio uncertainty, compatibility and download labels in all fourteen locales',()=>{expect(Object.keys(studioMessages).sort()).toEqual([...codes].sort());const keys=Object.keys(studioMessages['en-US']).sort();expect(keys).toHaveLength(13);for(const row of Object.values(studioMessages)){expect(Object.keys(row).sort()).toEqual(keys);for(const value of Object.values(row))expect(value.trim()).not.toBe('');}});

import {retrievalMessages} from './retrieval-messages';
it('provides B9d safety copy in all fourteen languages without fallback',()=>{expect(Object.keys(retrievalMessages).sort()).toEqual([...codes].sort());for(const values of Object.values(retrievalMessages)){expect(Object.keys(values).sort()).toEqual(Object.keys(retrievalMessages['en-US']).sort());for(const text of Object.values(values))expect(text.trim()).not.toBe('');}});

it('provides B9e transformation controls and destination limitations explicitly in all fourteen languages',()=>{
 expect(Object.keys(transformationMessages).sort()).toEqual([...codes].sort());
 for(const [code,values] of Object.entries(transformationMessages)){
  expect(Object.keys(values).sort()).toEqual(Object.keys(transformationMessages['en-US']).sort());
  for(const value of Object.values(values))expect(value.trim()).not.toBe('');
  expect(values.executionWarning).toContain('105000');
  if(code!=='en-US')expect(values.executionWarning).not.toBe(transformationMessages['en-US'].executionWarning);
 }
});

// Protect every locale value and the nested counts shape during catalog migration.
it('preserves the exact reviewed configuration messages and count labels', () => {
    const digest = createHash('sha256').update(JSON.stringify(configurationMessages)).digest('hex');
    expect(digest).toBe('11c803f10397944d14782ceac410705097e7bf4192f9eaf8b09dcfd3f69866a5');
});

it('preserves all reviewed transformation messages in their original key and locale order', () => {
    const digest = createHash('sha256').update(JSON.stringify(transformationMessages)).digest('hex');
    expect(digest).toBe('6ba823047a48e38e9e0bfd48849320e371521951dd83eb4d48e43c2baa31c90f');
});

it('preserves all reviewed library messages in their original key and locale order', () => {
    const digest = createHash('sha256').update(JSON.stringify(libraryMessages)).digest('hex');
    expect(digest).toBe('00091873ba1cd55462ae1dfb865ee94b00a2a2bd56c64a81715685eed7faafdb');
});

it('preserves all reviewed native messages in their original key and locale order', () => {
    const digest = createHash('sha256').update(JSON.stringify(nativeMessages)).digest('hex');
    expect(digest).toBe('6083f072d861657d9f4ec9a91e2d43846fa5920acd7dd131e8abf48074bc6aa4');
});

it('preserves all reviewed global messages in their original key and locale order', () => {
    const original = Object.fromEntries(Object.entries(globalMessages).map(([locale, messages]) => [
        locale, Object.fromEntries(Object.entries(messages).filter(([key]) => key !== 'selectResultType')),
    ]));
    const digest = createHash('sha256').update(JSON.stringify(original)).digest('hex');
    expect(digest).toBe('a8595f043dcee5ca05456be5ca0e4ce94ee5f0bc42e3ce32e1f73c2170d12e42');
});

it('publishes the explicit search result type instruction in every supported locale', () => {
    for (const locale of codes as (keyof typeof globalMessages)[])
        expect(globalMessages[locale].selectResultType.trim().length, locale).toBeGreaterThan(0);
    expect(globalMessages['en-US'].selectResultType).toBe('Select sources, notes, or both to search.');
    expect(globalMessages['zh-CN'].selectResultType).toBe('请选择资料、笔记，或同时搜索两者。');
});
