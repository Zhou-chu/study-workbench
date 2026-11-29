import { createRoot } from 'react-dom/client';
import { PreviewApp } from './PreviewApp';
import '../theme/fonts/fonts.css';
import '../theme/tokens.css';
import '../app/styles.css';
import '../theme/editorial.css';
import '../theme/study-layout.css';

createRoot(document.getElementById('root')!).render(<PreviewApp/>);
