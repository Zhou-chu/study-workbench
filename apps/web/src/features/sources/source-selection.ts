import { isRecord, type WorkbenchSelection, type SelectionView } from '@study/contracts';
export type SourceReadIntent = Readonly<{
    source_version_id: string;
    evidence_id?: string;
    page_index?: number;
}>;
export type SelectionIntent = WorkbenchSelection;
export function selectionFromView(value: SelectionView | null | unknown): SelectionIntent | null {
    if (!isRecord(value) || value.projection_status || !['independent', 'notebooklm'].includes(String(value.engine)) || !['local', 'remote'].includes(String(value.selection_origin)))
        return null;
    const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string' && !!x) && new Set(v).size === v.length && v.length <= 20;
    if (!ids(value.source_version_ids) || !ids(value.remote_source_ids))
        return null;
    const reading = value.reading;
    if (reading !== undefined && reading !== null && (!isRecord(reading) || reading.projection_status || typeof reading.source_version_id !== 'string' || !Number.isSafeInteger(reading.page_index) || Number(reading.page_index) < 0 || reading.evidence_id !== undefined && typeof reading.evidence_id !== 'string'))
        return null;
    return { engine: value.engine as SelectionIntent['engine'], selection_origin: value.selection_origin as SelectionIntent['selection_origin'], source_version_ids: [...value.source_version_ids], remote_source_ids: [...value.remote_source_ids], ...(reading === undefined ? {} : { reading: reading === null ? null : { source_version_id: reading.source_version_id as string, page_index: reading.page_index as number, ...(reading.evidence_id === undefined ? {} : { evidence_id: reading.evidence_id as string }) } }) };
}
export function includeImported(current: SelectionIntent, ids: readonly string[]): SelectionIntent { const next = [...new Set([...current.source_version_ids, ...ids])]; if (next.length > 20 || ids.some(id => !id))
    throw new Error('Selection limit'); return { ...current, source_version_ids: next, remote_source_ids: [...current.remote_source_ids] }; }
const sameOrderedIds = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length && left.every((id, index) => id === right[index]);

/** JSON object field order is not evidence; ID order and omitted/null reading still are. */
export function sameSelection(a: SelectionIntent, b: SelectionIntent): boolean {
    if (a.engine !== b.engine || a.selection_origin !== b.selection_origin ||
        !sameOrderedIds(a.source_version_ids, b.source_version_ids) ||
        !sameOrderedIds(a.remote_source_ids, b.remote_source_ids)) return false;
    const left = a.reading, right = b.reading;
    if (left == null || right == null) return left === right;
    return left.source_version_id === right.source_version_id &&
        left.page_index === right.page_index && left.evidence_id === right.evidence_id;
}

type VersionInstant = { wholeSecond: number; fraction: string };

function versionInstant(value: unknown): VersionInstant | null {
    const parts = typeof value === 'string'
        ? /^(\d{4}-\d{2}-\d{2})(?:(T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2}))?$/.exec(value)
        : null;
    if (!parts) return null;
    const [, day, time = '', fraction = '', zone = ''] = parts;
    const midnight = new Date(day + 'T00:00:00Z');
    // Date.parse normalizes impossible calendar days and truncates fractional precision.
    const wholeSecond = Date.parse(day + time + zone);
    if (!Number.isFinite(wholeSecond) || !Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day)
        return null;
    let end = fraction.length;
    while (end > 0 && fraction[end - 1] === '0') end--;
    return { wholeSecond, fraction: fraction.slice(0, end) };
}

function compareVersionInstants(left: VersionInstant, right: VersionInstant): number {
    if (left.wholeSecond !== right.wholeSecond) return left.wholeSecond - right.wholeSecond;
    return left.fraction === right.fraction ? 0 : left.fraction > right.fraction ? 1 : -1;
}

function latestVersionId(versions: readonly unknown[]): string | null {
    const seen = new Set<string>();
    let latest: string | null = null, latestTime: VersionInstant | null = null, tied = false;
    for (const version of versions) {
        if (isRecord(version) && version.projection_status) continue;
        if (!isRecord(version) || typeof version.source_version_id !== 'string' || !version.source_version_id.trim()) return null;
        const id = version.source_version_id, instant = versionInstant(version.created_at);
        // Do not treat stale known versions as current when another eligible row cannot be ordered.
        if (!instant || seen.has(id)) return null;
        seen.add(id);
        const order = latestTime ? compareVersionInstants(instant, latestTime) : 1;
        if (order > 0) {
            latest = id;
            latestTime = instant;
            tied = false;
        } else if (order === 0) {
            tied = true;
        }
    }
    return tied ? null : latest;
}

/** A known sole version can be opened without needing to establish any ordering. */
export function defaultReadableVersionId(versions: readonly unknown[]): string | null {
    const candidates = versions.filter(version => !isRecord(version) || !version.projection_status);
    const sole = candidates.length === 1 ? candidates[0] : null;
    if (isRecord(sole) && typeof sole.source_version_id === 'string' && sole.source_version_id.trim())
        return sole.source_version_id;
    return latestVersionId(candidates);
}

/** Latest date-qualified version per eligible source; no inferred IDs or ordering. */
export function latestEligibleVersionIds(sources: readonly unknown[]): string[] {
    const ids = new Set<string>();
    for (const source of sources) {
        if (!isRecord(source) || source.projection_status || typeof source.source_id !== 'string' || !source.source_id.trim() || !Array.isArray(source.versions))
            continue;
        const id = latestVersionId(source.versions);
        if (id !== null) ids.add(id);
    }
    return [...ids];
}
