// Form types mirror apps/worker/src/sites.ts.
export type PublicForm = {
	siteId: string;
	revision: number;
	categories: { id: string; requiresText: boolean; label?: Record<string, string> }[];
	defaultCategory: string;
	rating: { kind: 'thumbs' | 'stars'; categories: string[] } | null;
	contact: boolean;
	pageUrl: 'full' | 'path' | 'off';
	systemInfo: { categories: string[] } | null;
	turnstileSiteKey: string;
};

export type Rating = { kind: 'thumbs'; value: 'up' | 'down' } | { kind: 'stars'; value: 1 | 2 | 3 | 4 | 5 };

export type SystemInfo = {
	viewport?: { width: number; height: number };
	screen?: { width: number; height: number };
	dpr?: number;
	orientation?: 'portrait' | 'landscape';
	colorScheme?: 'light' | 'dark';
	language?: string;
	browser?: string;
	os?: string;
	device?: string;
};

export type Envelope = {
	requestId: string;
	formRevision: number;
	category: string;
	turnstileToken: string;
	message?: string;
	rating?: Rating;
	contact?: string;
	pageUrl?: string;
	context?: Record<string, string>;
	system?: SystemInfo;
};

export class TellboxError extends Error {
	constructor(readonly code: string, readonly status?: number, readonly field?: string) {
		super(code);
		this.name = 'TellboxError';
	}
}

export type Draft = {
	category: string;
	message?: string;
	rating?: Rating;
	contact?: string;
	includeSystem?: boolean;
	system?: SystemInfo;
	context?: Record<string, string>;
};

export type Prepared = Omit<Envelope, 'turnstileToken'>;

export type Client = {
	getForm(): Promise<PublicForm>;
	prepare(form: PublicForm, draft: Draft): Prepared;
	send(envelope: Prepared, turnstileToken: string): Promise<{ id: string; replayed: boolean }>;
};

function requestId(): string {
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6] & 0x0f) | 0x40;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createClient({ endpoint, site }: { endpoint: string; site: string }): Client {
	const base = endpoint.replace(/\/$/, '') + '/v1/sites/' + encodeURIComponent(site);

	async function request(path: string, init?: RequestInit) {
		let response: Response;
		try {
			response = await fetch(base + path, { ...init, credentials: 'omit' });
		} catch {
			throw new TellboxError('network');
		}
		const body = await response.json().catch(() => {
			throw new TellboxError('invalid_response', response.status);
		});
		if (!response.ok) {
			throw new TellboxError(body?.error ?? 'internal', response.status, body?.field);
		}
		return { body, status: response.status };
	}

	return {
		async getForm() {
			const { body, status } = await request('/form', { cache: 'no-store' });
			if (!Array.isArray(body?.categories)) throw new TellboxError('invalid_response', status);
			return body;
		},
		prepare(form, draft) {
			const { category, rating } = draft;
			const result: Prepared = { requestId: requestId(), formRevision: form.revision, category };
			const message = draft.message?.trim();
			const contact = draft.contact?.trim();
			const pageUrl = pageUrlFor(form.pageUrl, location);
			const context = cleanContext(draft.context);
			if (message) result.message = message;
			if (rating && form.rating?.kind === rating.kind && form.rating.categories.includes(category)) result.rating = { ...rating };
			if (contact && form.contact) result.contact = contact;
			if (pageUrl !== undefined) result.pageUrl = pageUrl;
			if (context) result.context = context;
			if (draft.includeSystem && form.systemInfo?.categories.includes(category)) result.system = draft.system ?? collectSystemInfo();
			return result;
		},
		async send(envelope, turnstileToken) {
			if (turnstileToken.length > 2048) throw new TellboxError('verification_failed');
			const payload = JSON.stringify({ ...envelope, turnstileToken });
			if (new TextEncoder().encode(payload).length > 16_384) throw new TellboxError('too_large');
			const { body, status } = await request('/submissions', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: payload,
			});
			if (typeof body?.id !== 'string') throw new TellboxError('invalid_response', status);
			return { id: body.id, replayed: status === 200 };
		},
	};
}

export function pageUrlFor(mode: PublicForm['pageUrl'], location: Location | URL): string | undefined {
	if (mode === 'off' || (location.protocol !== 'http:' && location.protocol !== 'https:')) return;
	const path = location.origin + location.pathname;
	if (mode === 'path') return path;
	const url = new URL(location.href);
	url.username = '';
	url.password = '';
	if (url.href.length <= 2048) return url.href;
	if (path.length <= 2048) return path;
}

export function cleanContext(context: Record<string, unknown> | undefined): Record<string, string> | undefined {
	const entries: [string, string][] = [];
	for (const [key, value] of Object.entries(context ?? {})) {
		if (!/^[a-zA-Z0-9_-]{1,32}$/.test(key) || typeof value !== 'string') continue;
		entries.push([key, value.slice(0, 200)]);
		if (entries.length === 10) break;
	}
	if (entries.length) return Object.fromEntries(entries);
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function dimensions(width: number, height: number) {
	if (Number.isFinite(width) && Number.isFinite(height)) {
		return { width: clamp(Math.round(width), 1, 100000), height: clamp(Math.round(height), 1, 100000) };
	}
}

type UserAgentData = { brands: { brand: string; version: string }[]; platform: string; mobile: boolean };

function identifyBrowser() {
	const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
	if (data) {
		// Chromium-based browsers also list "Chromium" and a GREASE brand such as "Not_A Brand"; prefer the product name.
		const brands = data.brands.filter(({ brand }) => !/^notabrand$/i.test(brand.replace(/[^a-z]/gi, '')));
		const brand = brands.find(({ brand }) => brand !== 'Chromium') ?? brands[0];
		return {
			browser: brand && [brand.brand, brand.version.split('.')[0]].filter(Boolean).join(' '),
			os: data.platform,
			device: data.mobile ? 'mobile' : 'desktop',
		};
	}
	const ua = navigator.userAgent;
	const browsers = [
		['Edge', /Edg(?:e|A|iOS)?\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/],
		['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+).*Safari\//],
	] as const;
	const match = browsers.find(([, pattern]) => pattern.test(ua));
	const browser = match && match[0] + ' ' + match[1].exec(ua)![1];
	const os = /Windows/.test(ua) ? 'Windows'
		: /Android/.test(ua) ? 'Android'
		: /iPhone|iPad|iPod|Macintosh.*Mobile/.test(ua) ? 'iOS'
		: /Macintosh|Mac OS X/.test(ua) ? 'macOS'
		: /Linux/.test(ua) ? 'Linux' : undefined;
	const device = /iPad|Tablet|Macintosh.*Mobile/.test(ua) || (os === 'Android' && !/Mobile/.test(ua)) ? 'tablet'
		: /Mobile|iPhone|iPod/.test(ua) ? 'mobile'
		: os ? 'desktop' : undefined;
	return { browser, os, device };
}

export function collectSystemInfo(): SystemInfo {
	const info: SystemInfo = {};
	const viewport = dimensions(window.innerWidth, window.innerHeight);
	const screen = dimensions(window.screen?.width, window.screen?.height);
	if (viewport) info.viewport = viewport;
	if (screen) info.screen = screen;
	if (Number.isFinite(window.devicePixelRatio)) info.dpr = clamp(Math.round(window.devicePixelRatio * 100) / 100, 0.1, 10);
	if (typeof window.matchMedia === 'function') {
		info.orientation = window.matchMedia('(orientation: portrait)').matches ? 'portrait' : 'landscape';
		info.colorScheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
	}
	const identification = { language: navigator.language, ...identifyBrowser() };
	for (const key of ['language', 'browser', 'os', 'device'] as const) {
		const value = identification[key];
		if (value) info[key] = value.slice(0, 64);
	}
	return info;
}

export type Turnstile = {
	render(container: HTMLElement, options: {
		sitekey: string;
		action: 'feedback';
		appearance: 'interaction-only';
		language: 'en' | 'de';
		theme: 'light' | 'dark' | 'auto';
		callback: (token: string) => void;
		'error-callback': () => void;
		'expired-callback': () => void;
	}): string;
	reset(id: string): void;
	remove(id: string): void;
};

declare global {
	interface Window { turnstile?: Turnstile }
}

let turnstileLoad: Promise<Turnstile> | undefined;

export function loadTurnstile(): Promise<Turnstile> {
	if (window.turnstile) return Promise.resolve(window.turnstile);
	return turnstileLoad ??= new Promise((resolve, reject) => {
		const script = document.createElement('script');
		// Forget a failed load so the next send can try again, for example after a blocker is turned off.
		const unavailable = () => {
			script.remove();
			turnstileLoad = undefined;
			reject(new TellboxError('verification_unavailable'));
		};
		script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
		script.async = true;
		script.onload = () => window.turnstile ? resolve(window.turnstile) : unavailable();
		script.onerror = unavailable;
		document.head.append(script);
	});
}
