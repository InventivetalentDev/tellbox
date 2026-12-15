import type { APIRoute } from 'astro';
import { guides } from '../lib/guides';
import { docs, tagline } from '../lib/readme';
import { textResponse } from '../lib/text-response';

// The llms.txt index (https://llmstxt.org) lists the Markdown version of every docs page.
export const GET: APIRoute = () => {
	const lines = [
		'# tellbox',
		'',
		`> ${tagline}`,
		'',
		'tellbox runs in your own Cloudflare account. Deploy a Worker first, then add the widget or build your own form with `@tellbox/core`.',
		'',
		'## For AI agents',
		'',
		...guides.map(guide => `- [${guide.title}](https://tellbox.dev${guide.rawPath}): ${guide.description}`),
		'',
		'## Docs',
		'',
		...docs.map(doc => `- [${doc.title}](https://tellbox.dev/docs/${doc.slug}.md)`),
		'',
	];
	return textResponse(lines.join('\n'));
};
