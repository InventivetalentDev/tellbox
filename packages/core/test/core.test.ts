import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanContext, collectSystemInfo, createClient, loadTurnstile, pageUrlFor, type PublicForm } from '../src/core.ts';

const endpoint = 'https://feedback.example.org';
const client = createClient({ endpoint: endpoint + '/', site: 'example' });
const route = endpoint + '/v1/sites/example';
const form: PublicForm = {
	siteId: 'example',
	revision: 1,
	categories: [{ id: 'bug', requiresText: true }, { id: 'general', requiresText: false }],
	defaultCategory: 'bug',
	rating: { kind: 'thumbs', categories: ['general'] },
	contact: true,
	pageUrl: 'off',
	systemInfo: { categories: ['bug'] },
	turnstileSiteKey: 'example-key',
};

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('createClient', () => {
	it('gets the form with credentials omitted', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(form));
		await expect(client.getForm()).resolves.toEqual(form);
		expect(fetch).toHaveBeenCalledWith(route + '/form', expect.objectContaining({ credentials: 'omit' }));
	});

	it('maps server errors, rejected fetches and unreadable responses', async () => {
		vi.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(Response.json({ error: 'site_not_found' }, { status: 404 }))
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce(new Response('Not JSON', { status: 502 }));
		await expect(client.getForm()).rejects.toMatchObject({ name: 'TellboxError', code: 'site_not_found', status: 404 });
		await expect(client.getForm()).rejects.toMatchObject({ code: 'network' });
		await expect(client.getForm()).rejects.toMatchObject({ code: 'invalid_response', status: 502 });
	});

	it('sends JSON and reports whether the receipt is a replay', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(Response.json({ id: 'receipt' }, { status: 200 }))
			.mockResolvedValueOnce(Response.json({ id: 'receipt' }, { status: 201 }))
			.mockResolvedValueOnce(Response.json({ error: 'invalid_field', field: 'category' }, { status: 400 }));
		const prepared = client.prepare(form, { category: 'bug', message: 'Example' });
		await expect(client.send(prepared, 'token-1')).resolves.toEqual({ id: 'receipt', replayed: true });
		expect(fetch).toHaveBeenCalledWith(route + '/submissions', {
			method: 'POST',
			credentials: 'omit',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ...prepared, turnstileToken: 'token-1' }),
		});
		await expect(client.send(prepared, 'token-2')).resolves.toEqual({ id: 'receipt', replayed: false });
		await expect(client.send(prepared, 'token-3')).rejects.toMatchObject({ code: 'invalid_field', status: 400, field: 'category' });
	});

	it('checks the byte budget before posting', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch');
		const prepared = client.prepare(form, { category: 'bug', message: '\u0000'.repeat(2000) });
		prepared.context = { a: '\u0000'.repeat(200), b: '\u0000'.repeat(200), c: '\u0000'.repeat(200) };
		await expect(client.send(prepared, 'x'.repeat(2048))).rejects.toMatchObject({ code: 'too_large' });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('prepares a UUIDv4 without crypto.randomUUID', () => {
		const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(0xff));
		vi.stubGlobal('crypto', { getRandomValues });
		const prepared = client.prepare(form, { category: 'bug' });
		expect(getRandomValues).toHaveBeenCalledWith(expect.any(Uint8Array));
		expect(prepared.requestId).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
	});

	it('trims text and omits fields the form does not allow', () => {
		const prepared = client.prepare({ ...form, contact: false }, {
			category: 'bug',
			message: '   ',
			rating: { kind: 'thumbs', value: 'up' },
			contact: 'alice@example.org',
		});
		expect(prepared).toEqual({ requestId: expect.any(String), category: 'bug', formRevision: 1 });

		const wrongKind = client.prepare(form, {
			category: 'general',
			rating: { kind: 'stars', value: 3 },
			includeSystem: true,
			contact: '   ',
		});
		expect(wrongKind).toEqual({ requestId: expect.any(String), category: 'general', formRevision: 1 });
	});

	it('includes allowed values and takes a snapshot of the draft', () => {
		const rating = { kind: 'thumbs', value: 'up' } as const;
		const context = { ref: 'entry' };
		const prepared = client.prepare({
			...form, pageUrl: 'full', systemInfo: { categories: ['general'] },
		}, {
			category: 'general',
			message: '  Feedback  ',
			contact: '  alice@example.org  ',
			includeSystem: true,
			rating,
			context,
		});
		context.ref = 'updated';
		expect(prepared).toEqual({
			requestId: expect.any(String),
			category: 'general',
			formRevision: 1,
			pageUrl: location.href,
			message: 'Feedback',
			contact: 'alice@example.org',
			system: collectSystemInfo(),
			rating,
			context: { ref: 'entry' },
		});
		expect(prepared.rating).not.toBe(rating);
	});
});

describe('pageUrlFor', () => {
	it('keeps the query and hash only in full mode', () => {
		const url = new URL('https://example.org/about?section=team#contact');
		expect(pageUrlFor('off', url)).toBeUndefined();
		expect(pageUrlFor('path', url)).toBe('https://example.org/about');
		expect(pageUrlFor('full', url)).toBe(url.href);
	});

	it('omits blob URLs even when they have an HTTPS origin', () => {
		const url = new URL('blob:https://example.org/id');
		expect(pageUrlFor('path', url)).toBeUndefined();
		expect(pageUrlFor('full', url)).toBeUndefined();
	});

	it('strips credentials from full URLs', () => {
		const url = new URL('https://alice:secret@example.org/about?section=team#contact');
		expect(pageUrlFor('full', url)).toBe('https://example.org/about?section=team#contact');
	});

	it('falls back to the path for long full URLs and omits an overlong path in full mode', () => {
		const query = new URL('https://example.org/about?q=' + 'x'.repeat(2048));
		const path = new URL('https://example.org/' + 'x'.repeat(2048));
		expect(pageUrlFor('full', query)).toBe('https://example.org/about');
		expect(pageUrlFor('full', path)).toBeUndefined();
		expect(pageUrlFor('path', path)).toBe(path.href);
	});
});

describe('cleanContext', () => {
	it('keeps the first ten valid string entries and truncates long values', () => {
		const entries = Object.fromEntries(Array.from({ length: 10 }, (_, n) => ['key-' + n, 'item']));
		const clean = cleanContext({ 'bad key': 'ignored', ['x'.repeat(33)]: 'ignored', numeric: 10, ref: 'a'.repeat(201), ...entries });
		expect(clean).toEqual({ ref: 'a'.repeat(200), ...Object.fromEntries(Object.entries(entries).slice(0, 9)) });
		expect(cleanContext({ invalid: true })).toBeUndefined();
		expect(cleanContext(undefined)).toBeUndefined();
	});
});

describe('collectSystemInfo', () => {
	it('clamps dimensions, device pixel ratio and strings, and parses the browser major version', () => {
		vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(120000);
		vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(0);
		vi.spyOn(window, 'screen', 'get').mockReturnValue({ ...window.screen, width: 900.8, height: 500.1 });
		vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(25);
		vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: true, media: query }) as MediaQueryList);
		vi.spyOn(navigator, 'language', 'get').mockReturnValue('x'.repeat(100));
		const ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/141.0.5.0 Safari/537.36 Edg/141.0.1.0';
		vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
		const system = collectSystemInfo();
		expect(system).toEqual({
			viewport: { width: 100000, height: 1 },
			screen: { width: 901, height: 500 },
			dpr: 10,
			orientation: 'portrait',
			colorScheme: 'dark',
			language: 'x'.repeat(64),
			browser: 'Edge 141',
			os: 'Windows',
			device: 'desktop',
		});
		expect(JSON.stringify(system)).not.toContain(ua);
	});

	it('prefers client hints and skips GREASE brands', () => {
		Object.defineProperty(navigator, 'userAgentData', {
			configurable: true,
			value: {
				brands: [{ brand: 'Not)A;Brand', version: '99' }, { brand: 'Chromium', version: '141.0' }],
				platform: 'Android',
				mobile: true,
			},
		});
		try {
			expect(collectSystemInfo()).toMatchObject({ browser: 'Chromium 141', os: 'Android', device: 'mobile' });
		} finally {
			Reflect.deleteProperty(navigator, 'userAgentData');
		}
	});
});

describe('loadTurnstile', () => {
	it('loads the script again after a failed load', async () => {
		// Capture the script instead of letting the test DOM try to fetch it.
		const scripts: HTMLScriptElement[] = [];
		vi.spyOn(document.head, 'append').mockImplementation(node => { scripts.push(node as HTMLScriptElement); });
		const failed = loadTurnstile();
		scripts[0].onerror!(new Event('error'));
		await expect(failed).rejects.toMatchObject({ code: 'verification_unavailable' });

		const loaded = loadTurnstile();
		expect(scripts).toHaveLength(2);
		const fake = { render: vi.fn(), reset: vi.fn(), remove: vi.fn() };
		window.turnstile = fake;
		(scripts[1].onload as () => void)();
		await expect(loaded).resolves.toBe(fake);
		delete window.turnstile;
	});
});
