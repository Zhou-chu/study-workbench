import { mergeConfig } from 'vitest/config';
import base from './vite.config';

const productionEntry = 'src="/src/main.tsx"';
const policy = "connect-src 'none'; form-action 'none'; base-uri 'none'";

export default mergeConfig(base, {
    plugins: [{
        name: 'notebook-synthetic-preview',
        transformIndexHtml: {
            order: 'pre' as const,
            handler(html: string) {
                if (!html.includes(productionEntry) || !html.includes('<head>')) {
                    throw new Error('Notebook preview entry could not be isolated');
                }
                return html
                    .replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="robots" content="noindex, nofollow">`)
                    .replace(productionEntry, 'src="/src/preview.tsx"')
                    .replace('<title>Notebook</title>', '<title>Notebook · Synthetic preview</title>');
            },
        },
    }],
});
