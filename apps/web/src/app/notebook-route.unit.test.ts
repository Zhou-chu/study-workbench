import { expect, it } from 'vitest';
import { notebookIdFromPathname } from './notebook-route';

it.each([
    ['/notebooks/lecture', 'lecture'],
    ['/notebooks/lecture/', 'lecture'],
    ['/notebooks/lecture/study', 'lecture'],
    ['/notebooks/lecture/study/', 'lecture'],
    ['/notebooks/%E7%94%B5%E5%8A%9B', '电力'],
    ['/notebooks/lecture%20notes', 'lecture notes'],
    ['/notebooks/note%3A123', 'note:123'],
])('reads notebook identity from %s', (path, id) => {
    expect(notebookIdFromPathname(path)).toBe(id);
});

it.each(['/', '/notebooks', '/sources', '/notebooks/lecture/settings', '/notebooks/lecture/other'])
('does not infer a notebook for unrelated route %s', path => {
    expect(notebookIdFromPathname(path)).toBeNull();
});
