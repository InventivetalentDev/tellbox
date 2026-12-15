import { defineConfig } from 'astro/config';

export default defineConfig({
	site: 'https://tellbox.dev',
	output: 'static',
	trailingSlash: 'always',
	devToolbar: { enabled: false },
});
