// Turns the repository README into the site's docs, so the two can't drift apart.
// Each `##` section becomes one docs page; links between sections become links between pages.
import GithubSlugger from 'github-slugger';
import { Marked, type Token, type Tokens } from 'marked';
import { codeToHtml } from 'shiki';
import readme from '../../../../README.md?raw';

/** `headingIds` holds the README-wide anchor of each heading in `tokens`, in order. */
export type Section = { slug: string; title: string; tokens: Token[]; headingIds: string[] };
/** `html` is the feature's text rendered as inline HTML. */
export type Feature = { title: string; html: string };

const marked = new Marked();
const tokens = marked.lexer(readme);

const sections: Section[] = [];
const introTokens: Token[] = [];
const pageOfAnchor = new Map<string, string>();
const slugger = new GithubSlugger();
for (const token of tokens) {
	if (token.type === 'heading' && token.depth === 1) continue;
	if (token.type === 'heading' && token.depth === 2) {
		const slug = slugger.slug(token.text);
		sections.push({ slug, title: token.text, tokens: [], headingIds: [] });
		pageOfAnchor.set(slug, slug);
		continue;
	}
	const current = sections.at(-1);
	if (!current) {
		introTokens.push(token);
		continue;
	}
	if (token.type === 'heading') {
		// Slug across the whole README, as GitHub does, so `#example-1` style anchors still match.
		const id = slugger.slug(token.text);
		pageOfAnchor.set(id, current.slug);
		current.headingIds.push(id);
	}
	current.tokens.push(token);
}

export const docs: { slug: string; title: string }[] = sections.map(({ slug, title }) => ({ slug, title }));

/** The README's first paragraph. */
export const tagline: string = (introTokens.find(token => token.type === 'paragraph') as Tokens.Paragraph).text;

/** The README's feature list, as `**Title:** text` pairs. */
export const features: Feature[] = (introTokens.find(token => token.type === 'list') as Tokens.List).items.map(item => {
	const match = /^\*\*(.+?):\*\*\s*(.*)$/s.exec(item.text);
	// The README writes "**Widget:** one script tag"; start the text with a capital on its own.
	const rest = (match?.[2] ?? item.text).replace(/^[a-z]/, letter => letter.toUpperCase());
	return { title: match?.[1] ?? '', html: marked.parseInline(rest, { async: false }) };
});

export function getSection(slug: string): Section {
	const section = sections.find(item => item.slug === slug);
	if (!section) throw new Error(`No README section with slug ${slug}`);
	return section;
}

/** Returns the docs URL for a README anchor such as `#configure-a-site`. */
export function docsHref(anchor: string): string {
	const id = anchor.replace(/^#/, '');
	const page = pageOfAnchor.get(id);
	if (!page) return anchor;
	return page === id ? `/docs/${page}/` : `/docs/${page}/#${id}`;
}

/** Raw Markdown copies of the agent guides, served at the site root. */
const rawGuides: Record<string, string> = {
	'https://tellbox.dev/setup.md': '/docs/agents/setup/',
	'https://tellbox.dev/integrate.md': '/docs/agents/integrate/',
};

/**
 * Turns a link to tellbox.dev into a link within the site. Links to raw Markdown, which the guides use
 * because agents read them, point at the matching docs pages instead.
 */
export function siteHref(href: string): string {
	if (Object.hasOwn(rawGuides, href)) return rawGuides[href];
	const rawDoc = /^https:\/\/tellbox\.dev\/docs\/([a-z0-9-]+)\.md(#.*)?$/.exec(href);
	if (rawDoc) return `/docs/${rawDoc[1]}/${rawDoc[2] ?? ''}`;
	return href.startsWith('https://tellbox.dev/') ? href.slice('https://tellbox.dev'.length) : href;
}

export type RenderOptions = {
	/** The headings' ids in order; headings without one get a slug of their text. */
	headingIds?: string[];
	/** How many levels headings move up. README sections use 1, so a section's `###` becomes the page's `h2`. */
	headingShift?: number;
	/** Map `#anchor` links to README docs pages. Turn it off for documents with their own anchors. */
	readmeAnchors?: boolean;
};

/**
 * Renders Markdown tokens to HTML. Headings never render above `h2`, because the page has its own `h1`.
 * Code blocks use Shiki with a light and a dark theme: style `.shiki` with `--shiki-light` and `--shiki-dark`.
 */
export async function render(source: Token[], { headingIds = [], headingShift = 1, readmeAnchors = true }: RenderOptions = {}): Promise<string> {
	const list = structuredClone(source);
	const highlights: Promise<void>[] = [];
	marked.walkTokens(list, token => {
		if (token.type === 'link') token.href = readmeAnchors && token.href.startsWith('#') ? docsHref(token.href) : siteHref(token.href);
		if (token.type === 'code') {
			const code = token as Tokens.Code;
			highlights.push(codeToHtml(code.text, {
				// A `ts nocheck` fence is still TypeScript; the word only tells the docs check to skip it.
				lang: code.lang?.split(' ')[0] || 'text',
				themes: { light: 'github-light', dark: 'github-dark' },
				defaultColor: false,
			}).then(html => {
				Object.assign(token, { type: 'html', block: true, pre: false, text: html, raw: html });
			}));
		}
	});
	await Promise.all(highlights);

	const ids = [...headingIds];
	const pageSlugger = new GithubSlugger();
	const renderer = new Marked({
		renderer: {
			heading({ tokens: inline, depth, text }) {
				const level = Math.max(depth - headingShift, 2);
				return `<h${level} id="${ids.shift() ?? pageSlugger.slug(text)}">${this.parser.parseInline(inline)}</h${level}>\n`;
			},
		},
	});
	return renderer.parser(list);
}

export async function renderSection(slug: string): Promise<string> {
	const section = getSection(slug);
	return render(section.tokens, { headingIds: section.headingIds });
}

/**
 * A README section as Markdown for agents. Headings move up one level under the section's `#` title,
 * and links to other sections point at their Markdown copies.
 */
export function sectionMarkdown(slug: string): string {
	const section = getSection(slug);
	const body = section.tokens
		.map(token => token.type === 'heading' ? token.raw.replace(/^#/, '') : token.raw)
		.join('')
		.trim()
		.replace(/\]\(#([^)]+)\)/g, (_, anchor) => `](https://tellbox.dev${docsHref(anchor).replace(/\/(#|$)/, '.md$1')})`);
	return `# ${section.title}\n\n${body}\n`;
}
