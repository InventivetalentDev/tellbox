export type CategoryConfig = { id: string; requiresText: boolean; label?: Record<string, string> };
export type TargetConfig =
	| { id: string; type: 'discord' | 'slack'; urlSecret: string; categories?: string[]; payload?: 'full' | 'summary' }
	| { id: string; type: 'ntfy'; urlSecret: string; tokenSecret?: string; categories?: string[]; payload?: 'full' | 'summary' }
	| { id: string; type: 'webhook'; urlSecret: string; signingSecret: string; categories?: string[]; payload?: 'full' | 'summary' };

export type SiteConfig = {
	id: string;
	revision: number;
	allowedOrigins: string[];
	categories: CategoryConfig[];
	defaultCategory: string;
	rating: { kind: 'thumbs' | 'stars'; categories: string[] } | null;
	contact: boolean;
	pageUrl: 'full' | 'path' | 'off';
	/** Path patterns whose `*` segments are replaced with `*` before the page URL is stored, e.g. `/invite/*`. */
	redactPaths?: string[];
	systemInfo: { categories: string[] } | null;
	retentionDays: number;
	turnstile: { siteKey: string; secret: string };
	targets: TargetConfig[];
};

export type PublicForm = Pick<SiteConfig, 'revision' | 'categories' | 'defaultCategory' | 'rating' | 'contact' | 'pageUrl' | 'systemInfo'> & {
	siteId: string;
	turnstileSiteKey: string;
};

export class SiteConfigError extends Error {}

export function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const siteId = /^[a-z0-9-]{1,64}$/;
let cache: { source: unknown[]; sites: Map<string, SiteConfig> } | undefined;

export function getSites(env: Pick<WorkerEnv, 'SITES'>): Map<string, SiteConfig> {
	const source = env.SITES;
	if (cache && cache.source === source) return cache.sites;

	if (!Array.isArray(source)) throw new SiteConfigError('Invalid SITES array');
	const sites = new Map<string, SiteConfig>();
	for (const [index, raw] of source.entries()) {
		const site = validateSite(raw, index);
		if (sites.has(site.id)) throw new SiteConfigError(`Duplicate id for site ${site.id}`);
		sites.set(site.id, site);
	}
	cache = { source, sites };
	return sites;
}

function validateSite(raw: unknown, index: number): SiteConfig {
	const name = isObject(raw) && typeof raw.id === 'string' && siteId.test(raw.id) ? raw.id : `SITES[${index}]`;
	function check(valid: unknown, field: string): asserts valid {
		if (!valid) throw new SiteConfigError(`Invalid ${field} for site ${name}`);
	}
	function object(value: unknown, field: string, keys: string): Record<string, unknown> {
		check(isObject(value), field);
		check(Object.keys(value).every(key => keys.split(' ').includes(key)), `${field} (unknown key)`);
		return value;
	}
	const text = (value: unknown) => typeof value === 'string' && value.length > 0;
	const positiveInt = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value > 0;

	const site = object(raw, 'config', 'id revision allowedOrigins categories defaultCategory rating contact pageUrl redactPaths systemInfo retentionDays turnstile targets');
	check(typeof site.id === 'string' && siteId.test(site.id), 'id');
	check(positiveInt(site.revision), 'revision');
	check(Array.isArray(site.allowedOrigins) && site.allowedOrigins.length > 0 && site.allowedOrigins.every(origin => {
		const url = typeof origin === 'string' ? URL.parse(origin) : null;
		return url && (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === origin;
	}), 'allowedOrigins');
	check(Array.isArray(site.categories) && site.categories.length > 0, 'categories');
	const categoryIds = new Set<string>();
	for (const [index, value] of site.categories.entries()) {
		const field = `categories[${index}]`;
		const category = object(value, field, 'id requiresText label');
		check(typeof category.id === 'string' && /^[a-z0-9-]{1,32}$/.test(category.id) && !categoryIds.has(category.id), `${field}.id`);
		categoryIds.add(category.id);
		check(typeof category.requiresText === 'boolean', `${field}.requiresText`);
		check(category.label === undefined || (isObject(category.label) && Object.values(category.label).every(label => typeof label === 'string')), `${field}.label`);
	}
	const hasCategory = (id: unknown) => typeof id === 'string' && categoryIds.has(id);
	const categoryList = (value: unknown) => Array.isArray(value) && value.every(hasCategory);
	check(hasCategory(site.defaultCategory), 'defaultCategory');
	if (site.rating !== null) {
		const rating = object(site.rating, 'rating', 'kind categories');
		check(rating.kind === 'thumbs' || rating.kind === 'stars', 'rating.kind');
		check(categoryList(rating.categories), 'rating.categories');
	}
	check(typeof site.contact === 'boolean', 'contact');
	check(site.pageUrl === 'full' || site.pageUrl === 'path' || site.pageUrl === 'off', 'pageUrl');
	check(site.redactPaths === undefined || (Array.isArray(site.redactPaths) && site.redactPaths.length <= 20 &&
		site.redactPaths.every(pattern => typeof pattern === 'string' && /^(\/[^/?#\s]+)+$/.test(pattern) && pattern.includes('*') &&
			pattern.split('/').every(segment => segment === '*' || !segment.includes('*')) &&
			// Rejects patterns that never match a parsed URL, such as dot segments or unencoded non-ASCII characters.
			new URL(pattern, 'https://example.org').pathname === pattern)), 'redactPaths');
	if (site.systemInfo !== null) {
		const system = object(site.systemInfo, 'systemInfo', 'categories');
		check(categoryList(system.categories), 'systemInfo.categories');
	}
	check(positiveInt(site.retentionDays), 'retentionDays');
	const turnstile = object(site.turnstile, 'turnstile', 'siteKey secret');
	check(text(turnstile.siteKey), 'turnstile.siteKey');
	check(text(turnstile.secret), 'turnstile.secret');

	check(Array.isArray(site.targets), 'targets');
	const targetIds = new Set<string>();
	for (const [index, value] of site.targets.entries()) {
		const field = `targets[${index}]`;
		check(isObject(value), field);
		const type = value.type;
		check(type === 'discord' || type === 'slack' || type === 'ntfy' || type === 'webhook', `${field}.type`);
		const extra = type === 'ntfy' ? ' tokenSecret' : type === 'webhook' ? ' signingSecret' : '';
		const target = object(value, field, 'id type urlSecret categories payload' + extra);
		check(typeof target.id === 'string' && target.id.length > 0 && !targetIds.has(target.id), `${field}.id`);
		targetIds.add(target.id);
		check(text(target.urlSecret), `${field}.urlSecret`);
		check(target.categories === undefined || categoryList(target.categories), `${field}.categories`);
		check(target.payload === undefined || target.payload === 'full' || target.payload === 'summary', `${field}.payload`);
		if (type === 'webhook') check(text(target.signingSecret), `${field}.signingSecret`);
		if (type === 'ntfy' && target.tokenSecret !== undefined) check(text(target.tokenSecret), `${field}.tokenSecret`);
	}
	return raw as SiteConfig;
}

export function publicForm(site: SiteConfig): PublicForm {
	const { id, revision, categories, defaultCategory, rating, contact, pageUrl, systemInfo, turnstile } = site;
	return { siteId: id, revision, categories, defaultCategory, rating, contact, pageUrl, systemInfo, turnstileSiteKey: turnstile.siteKey };
}

/**
 * Replaces each path segment that a pattern's `*` matches with `*`. A pattern matches the start of the path, so the
 * pattern for invite links also redacts the token in `/invite/<token>/accept` and keeps `accept`. Segments are compared
 * as they appear in the URL, percent-encoded.
 */
export function redactPath(pathname: string, patterns: string[] | undefined): string {
	if (!patterns?.length) return pathname;
	const segments = pathname.split('/');
	// Every pattern is matched against the original path, so one pattern can't stop another from matching.
	const masked = new Set<number>();
	for (const pattern of patterns) {
		const parts = pattern.split('/');
		if (parts.length > segments.length) continue;
		if (!parts.every((part, index) => part === '*' ? segments[index] !== '' : part === segments[index])) continue;
		parts.forEach((part, index) => {
			if (part === '*') masked.add(index);
		});
	}
	return segments.map((segment, index) => masked.has(index) ? '*' : segment).join('/');
}

export function readSecret(env: WorkerEnv, name: string): string | undefined {
	const value = (env as unknown as Record<string, string | undefined>)[name];
	return typeof value === 'string' && value ? value : undefined;
}
