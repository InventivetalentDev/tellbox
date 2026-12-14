// Each Worker serves the integration guide that matches its code at /v1/integrate.md.
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist/public/v1', { recursive: true });
copyFileSync('../../INTEGRATE.md', 'dist/public/v1/integrate.md');
