import { expect, it } from 'vitest';
import { selection } from '../../test/source-fixtures';
import type { WorkbenchSelection } from '@study/contracts';
import { defaultReadableVersionId, includeImported, latestEligibleVersionIds, sameSelection, selectionFromView } from './source-selection';

it('explicit inclusion preserves reading and rejects more than twenty without truncation', () => { expect(includeImported(selection, ['v-new'])).toEqual({ ...selection, source_version_ids: ['v-old', 'v-new'] }); expect(() => includeImported({ ...selection, source_version_ids: Array.from({ length: 20 }, (_, i) => String(i)) }, ['new'])).toThrow(); expect(selectionFromView({ engine: 'future', selection_origin: 'local', source_version_ids: [], remote_source_ids: [] })).toBeNull(); });

const version = (id: string, created_at?: string) => ({ source_version_id: id, created_at });
const source = (id: string, versions: ReturnType<typeof version>[]) => ({ source_id: id, versions });

it('orders eligible versions by instant rather than wire order or ingestion state, in displayed source order', () => {
    const rows = [
        source('sB', [version('vB', '2026-11-08')]),
        { ...source('sA', [version('v-old', '2026-11-08T09:00:00+02:00')]), versions: [
            version('v-old', '2026-11-08T09:00:00+02:00'),
            { ...version('vA', '2026-11-08T08:00:00Z'), status: 'pending' },
            { ...version('ignored', '2026-11-09'), projection_status: 'invalid' as const },
        ] },
        { ...source('invalid-source', [version('ignored-source-version', '2026-11-09')]), projection_status: 'unknown' as const },
        source('classic', []),
    ];
    expect(latestEligibleVersionIds(rows)).toEqual(['vB', 'vA']);
    expect(latestEligibleVersionIds(rows.map(row => ({ ...row, versions: [...row.versions].reverse() })))).toEqual(['vB', 'vA']);
});

it.each([
    [version('undated')],
    [version('valid', '2026-11-08'), version('missing-date')],
    [version('valid', '2026-11-08'), version('broken-day', '2026-02-30')],
    [version('valid', '2026-11-08'), version('local-time', '2026-11-09T10:00:00')],
    [version('same', '2026-11-08T10:00:00Z'), version('tied', '2026-11-08T11:00:00+01:00')],
    [version('duplicate', '2026-11-08'), version('duplicate', '2026-11-09')],
    [version('  ', '2026-11-08')],
].map(versions => ({ versions })))('does not guess current identity from incomplete, duplicate or tied versions: $versions', ({ versions }) => {
    expect(latestEligibleVersionIds([source('ambiguous', versions)])).toEqual([]);
});

it('opens a known sole readable version, but does not infer a singleton through unidentified competitors', () => {
    const known = version('v-known');
    expect(defaultReadableVersionId([known, { projection_status: 'invalid' }])).toBe('v-known');
    expect(defaultReadableVersionId([known, { created_at: '2026-11-08' }])).toBeNull();
    expect(latestEligibleVersionIds([source('readable-but-undated', [known])])).toEqual([]);
});

it('confirms an equivalent saved selection regardless of object field order', () => {
    const wire = { ...selection, reading: { source_version_id: 'v-old', page_index: 3, evidence_id: 'e1' } };
    const submitted: WorkbenchSelection = {
        remote_source_ids: [],
        source_version_ids: ['v-old'],
        selection_origin: 'local',
        engine: 'independent',
        reading: { evidence_id: 'e1', page_index: 3, source_version_id: 'v-old' },
    };
    expect(sameSelection(submitted, selectionFromView(wire)!)).toBe(true);
});

it('does not confirm a different scope or reading position', () => {
    const initial = { ...selection, source_version_ids: ['v-old', 'v-new'], remote_source_ids: ['remote-1', 'remote-2'] };
    for (const changed of [
        { ...initial, engine: 'notebooklm' as const },
        { ...initial, selection_origin: 'remote' as const },
        { ...initial, source_version_ids: ['v-new', 'v-old'] },
        { ...initial, source_version_ids: ['v-old'] },
        { ...initial, remote_source_ids: ['remote-2', 'remote-1'] },
        { ...initial, reading: { source_version_id: 'v-old', page_index: 4 } },
        { ...initial, reading: { source_version_id: 'v-new', page_index: 3 } },
        { ...initial, reading: { source_version_id: 'v-old', page_index: 3, evidence_id: 'e2' } },
        { ...initial, reading: null },
    ]) expect(sameSelection(initial, changed)).toBe(false);
    const { reading: omitted, ...withoutReading } = initial;
    expect(omitted).toBeDefined();
    expect(sameSelection(withoutReading, { ...withoutReading, reading: null })).toBe(false);
    expect(sameSelection(withoutReading, { ...withoutReading })).toBe(true);
    expect(sameSelection({ ...withoutReading, reading: null }, { ...withoutReading, reading: null })).toBe(true);
});

it('opens the newest source revision when two saved versions differ only below a millisecond', () => {
    const older = {source_version_id:'older', created_at:'2026-12-14T01:02:03.123401Z'};
    const newer = {source_version_id:'newer', created_at:'2026-12-14T09:02:03.123402+08:00'};
    expect(defaultReadableVersionId([newer, older])).toBe('newer');
    expect(latestEligibleVersionIds([{source_id:'s', versions:[older, newer]}])).toEqual(['newer']);
});

it('does not choose arbitrarily when equivalent time zones or trailing zeros describe the same instant', () => {
    const utc = {source_version_id:'utc', created_at:'2026-12-14T01:02:03.1234Z'};
    const other = {source_version_id:'other', created_at:'2026-12-14T09:02:03.123400+08:00'};
    expect(defaultReadableVersionId([utc, other])).toBeNull();
    expect(latestEligibleVersionIds([{source_id:'s', versions:[other, utc]}])).toEqual([]);
});

it('normalizes all-zero fractions while retaining meaningful precision', () => {
    const plain = version('plain', '2026-12-14T01:02:03Z');
    const zeros = version('zeros', '2026-12-14T09:02:03.000000+08:00');
    const slightlyLater = version('slightly-later', '2026-12-14T01:02:03.00000100Z');
    expect(defaultReadableVersionId([plain, zeros])).toBeNull();
    expect(defaultReadableVersionId([slightlyLater, zeros])).toBe('slightly-later');
});
