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

/**
 * Renders README tokens to HTML. Headings move up one level, so a section's `###` becomes the page's `h2`.
 * Code blocks use Shiki with a light and a dark theme: style `.shiki` with `--shiki-light` and `--shiki-dark`.
 * `headingIds` gives the headings' ids in order; headings without one get a slug of their text.
 */
export async function render(source: Token[], headingIds: string[] = []): Promise<string> {
	const list = structuredClone(source);
	const highlights: Promise<void>[] = [];
	marked.walkTokens(list, token => {
		if (token.type === 'link' && token.href.startsWith('#')) token.href = docsHref(token.href);
		if (token.type === 'code') {
			const code = token as Tokens.Code;
			highlights.push(codeToHtml(code.text, {
				lang: code.lang || 'text',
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
				const level = Math.max(depth - 1, 2);
				return `<h${level} id="${ids.shift() ?? pageSlugger.slug(text)}">${this.parser.parseInline(inline)}</h${level}>\n`;
			},
		},
	});
	return renderer.parser(list);
}

export async function renderSection(slug: string): Promise<string> {
	const section = getSection(slug);
	return render(section.tokens, section.headingIds);
}
