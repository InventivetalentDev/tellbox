// The guides for AI coding agents, SETUP.md and INTEGRATE.md, from the repository root.
// The site renders each one as a docs page and also serves the Markdown as it is.
import { Marked, type Token } from 'marked';
import integrate from '../../../../INTEGRATE.md?raw';
import setup from '../../../../SETUP.md?raw';

/** `markdown` is the file as written; `tokens` leave out its `#` title, which the page renders itself. */
export type Guide = { slug: string; title: string; description: string; rawPath: string; markdown: string; tokens: Token[] };

function guide(slug: string, markdown: string, description: string): Guide {
	const tokens = new Marked().lexer(markdown);
	const titleIndex = tokens.findIndex(token => token.type === 'heading' && token.depth === 1);
	if (titleIndex === -1) throw new Error(`${slug} guide has no # title`);
	const title = (tokens[titleIndex] as Token & { text: string }).text;
	return { slug, title, description, rawPath: `/${slug}.md`, markdown, tokens: tokens.filter((_, index) => index !== titleIndex) };
}

export const guides: Guide[] = [
	guide('setup', setup, 'Deploy and configure a tellbox Worker.'),
	guide('integrate', integrate, 'Add a feedback form that matches the site’s design.'),
];

export function getGuide(slug: string): Guide {
	const found = guides.find(item => item.slug === slug);
	if (!found) throw new Error(`No guide with slug ${slug}`);
	return found;
}
