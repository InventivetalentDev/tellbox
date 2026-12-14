import { guides } from './guides';
import { docs } from './readme';

export type DocsLink = { href: string; title: string };

/** The docs sidebar: README sections first, then the agent guides. The "Next" links follow the same order. */
export const docsGroups: { title: string; links: DocsLink[] }[] = [
	{ title: 'Documentation', links: docs.map(({ slug, title }) => ({ href: `/docs/${slug}/`, title })) },
	{ title: 'For AI agents', links: guides.map(({ slug, title }) => ({ href: `/docs/agents/${slug}/`, title })) },
];

export function nextDoc(href: string): DocsLink | undefined {
	const links = docsGroups.flatMap(group => group.links);
	return links[links.findIndex(link => link.href === href) + 1];
}
