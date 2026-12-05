import { expect, it } from 'vitest';
import { detectLocale } from './index';
import { messageCatalog, orderedMessageCatalog, publishedLocaleOrder, studyWorkspaceNotice } from './message-catalog';

it.each(['zh-CN', 'zh-TW', 'ja-JP', 'en-US'] as const)('uses the exact supported locale %s', locale => {
    expect(detectLocale(locale)).toBe(locale);
});

it.each([['en-GB', 'en-US'], ['zh-HK', 'zh-CN'], ['fr-CA', 'fr-FR'], ['pt-PT', 'pt-BR'], ['ko-KR', 'en-US'], ['', 'en-US']] as const)
('maps browser locale %s to %s', (input, expected) => {
    expect(detectLocale(input)).toBe(expected);
});

it('transposes a complete message catalog and preserves authored labels for all locales', () => {
    const rows = { notice: studyWorkspaceNotice };
    const catalog = messageCatalog(rows);
    expect(Object.keys(catalog)).toHaveLength(14);
    for (const locale of publishedLocaleOrder) expect(catalog[locale]).toEqual({ notice: studyWorkspaceNotice[locale] });
});

it('preserves an explicitly requested locale iteration order', () => {
    const catalog = messageCatalog({ notice: studyWorkspaceNotice }, ['ja-JP', 'zh-TW', 'en-US']);
    expect(Object.keys(catalog)).toEqual(['ja-JP', 'zh-TW', 'en-US']);
    expect(catalog['zh-TW'].notice).toBe(studyWorkspaceNotice['zh-TW']);
});

it('preserves authored locale order and handles an empty catalog', () => {
    const catalog = orderedMessageCatalog({ notice: studyWorkspaceNotice });
    expect(Object.keys(catalog)).toEqual(Object.keys(studyWorkspaceNotice));
    expect(catalog['ja-JP'].notice).toBe(studyWorkspaceNotice['ja-JP']);
    expect(orderedMessageCatalog({})).toEqual({});
});
