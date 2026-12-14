import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { AppProviders } from './app/providers';
import { NotebookShell } from './features/notebooks/NotebookShell';
import { longPreviewContent } from './test/fixtures';
import './theme/fonts/fonts.css';
import './theme/tokens.css';
import './app/styles.css';
import './theme/editorial.css';
import './theme/study-layout.css';

// No session provider, workspace data, or transport is passed to this entry.
createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={['/__preview/workspace']}>
        <AppProviders><NotebookShell previewContent={longPreviewContent} /></AppProviders>
    </MemoryRouter>,
);
