import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.ts';
import { getSites, redactPath, type SiteConfig } from '../src/sites.ts';

const ORIGIN = 'https://example.com';
const WORKER = 'https://worker.example.com';
const VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const goodVerification = { success: true, action: 'feedback', hostname: 'example.com' };

let verification: object;
let unavailable: boolean;
let ip = 0;

const formUrl = (site = 'example') => `${WORKER}/v1/sites/${site}/form`;

function report(overrides: Record<string, unknown> = {}) {
	return { requestId: crypto.randomUUID(), formRevision: 1, category: 'bug', message: '  Example feedback  ', turnstileToken: 'test-token', ...overrides };
}

function post(body: BodyInit, site = 'example', origin = ORIGIN, headers: HeadersInit = {}): Request {
	return new Request(`${WORKER}/v1/sites/${site}/submissions`, {
		method: 'POST',
		headers: { Origin: origin, 'content-type': 'application/json', 'CF-Connecting-IP': `192.0.2.${++ip}`, ...headers },
		body,
	});
}

async function submit(body: object, site = 'example', origin = ORIGIN) {
	return exports.default.fetch(post(JSON.stringify(body), site, origin));
}

async function direct(body: object, testEnv: WorkerEnv) {
	const ctx = createExecutionContext();
	const response = await worker.fetch(post(JSON.stringify(body)), testEnv, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

beforeEach(async () => {
	await env.DB.prepare('DELETE FROM submissions').run();
	verification = goodVerification;
	unavailable = false;
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, _init) => {
		const url = String(input);
		if (url === VERIFY) {
			if (unavailable) throw new Error('test network error');
			return Response.json(verification);
		}
		if (url === ORIGIN + '/discord?wait=true' || url === ORIGIN + '/webhook' || url === ORIGIN + '/slack' || url === ORIGIN + '/ntfy') {
			return new Response(null, { status: 204 });
		}
		throw new Error('Unexpected outbound request');
	});
});

afterEach(() => vi.restoreAllMocks());

describe('Site config and form', () => {
	it('loads valid config and rejects unknown keys, bad references and duplicate ids', () => {
		const site = getSites(env).get('example')!;
		expect(site.categories.map(category => category.id)).toEqual(['bug', 'general']);
		const config = (...sites: unknown[]) => getSites({ SITES: sites });
		expect(() => config({ ...site, turnstile: { ...site.turnstile, extra: true } })).toThrow(/turnstile.*unknown key.*example/);
		expect(() => config({ ...site, rating: { kind: 'thumbs', categories: ['bad'] } })).toThrow(/rating.categories.*example/);
		expect(() => config(site, site)).toThrow(/id.*example/);
	});

	it('accepts only redactPaths patterns with whole-segment wildcards', () => {
		const site = getSites(env).get('example')!;
		const config = (redactPaths: unknown) => getSites({ SITES: [{ ...site, redactPaths }] });
		expect(config(['/invite/*', '/teams/*/keys/*']).get('example')!.redactPaths).toEqual(['/invite/*', '/teams/*/keys/*']);
		for (const bad of ['invite/*', '/invite/', '/invite/x*', '/invite', '/invite/*?x', '/a//*', 'x', '/a/./*', '/a/%2E/*', '/é/*']) {
			expect(() => config([bad])).toThrow(/redactPaths.*example/);
		}
		expect(() => config('/invite/*')).toThrow(/redactPaths/);
	});

	it('redacts matching path segments from the start of the path', () => {
		const patterns = ['/teams/invite/*', '/s/*/edit'];
		expect(redactPath('/teams/invite/abc123', patterns)).toBe('/teams/invite/*');
		expect(redactPath('/teams/invite/abc123/accept', patterns)).toBe('/teams/invite/*/accept');
		expect(redactPath('/teams/invite/', patterns)).toBe('/teams/invite/');
		expect(redactPath('/teams/invites/abc', patterns)).toBe('/teams/invites/abc');
		expect(redactPath('/x/teams/invite/abc', patterns)).toBe('/x/teams/invite/abc');
		expect(redactPath('/s/42/edit', patterns)).toBe('/s/*/edit');
		expect(redactPath('/s/42/view', patterns)).toBe('/s/42/view');
		expect(redactPath('/teams/invite/abc', undefined)).toBe('/teams/invite/abc');
		expect(redactPath('/teams/invite/abc', ['/*/invite', '/teams/invite/*'])).toBe('/*/invite/*');
	});

	it('serves the public projection with exact-origin CORS', async () => {
		const response = await exports.default.fetch(formUrl(), { headers: { Origin: ORIGIN } });
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('public, max-age=60');
		expect(response.headers.get('access-control-allow-origin')).toBe(ORIGIN);
		expect(response.headers.get('vary')).toBe('Origin');
		expect(await response.json()).toEqual({
			siteId: 'example', revision: 1,
			categories: [{ id: 'bug', requiresText: true, label: { en: 'Bug' } }, { id: 'general', requiresText: false }],
			defaultCategory: 'bug', rating: { kind: 'thumbs', categories: ['general'] },
			contact: true, pageUrl: 'path', systemInfo: { categories: ['bug'] }, turnstileSiteKey: '1x00000000000000000000AA',
		});
		const disallowed = await exports.default.fetch(formUrl(), { headers: { Origin: ORIGIN + ':3000' } });
		expect(disallowed.status).toBe(200);
		expect(disallowed.headers.has('access-control-allow-origin')).toBe(false);
		expect(disallowed.headers.get('vary')).toBe('Origin');
		const missing = await exports.default.fetch(formUrl('missing'));
		expect(missing.status).toBe(404);
		expect(missing.headers.get('vary')).toBe('Origin');
		expect(await missing.json()).toEqual({ error: 'site_not_found' });
	});

	it('answers preflight for both routes and rejects other methods', async () => {
		for (const url of [formUrl(), post('{}').url]) {
			const response = await exports.default.fetch(url, { method: 'OPTIONS', headers: { Origin: ORIGIN } });
			expect(response.status).toBe(204);
			expect(response.headers.get('access-control-allow-origin')).toBe(ORIGIN);
			expect(response.headers.get('vary')).toBe('Origin');
			expect(response.headers.get('access-control-allow-methods')).toBe('GET, POST');
			expect(response.headers.get('access-control-allow-headers')).toBe('content-type');
			expect(response.headers.get('access-control-max-age')).toBe('86400');
			expect(response.headers.has('access-control-allow-credentials')).toBe(false);
		}
		const response = await exports.default.fetch(formUrl(), { method: 'POST', headers: { Origin: ORIGIN } });
		expect(response.status).toBe(405);
		expect(response.headers.get('allow')).toBe('GET');
		expect(response.headers.get('access-control-allow-origin')).toBe(ORIGIN);
	});
});

describe('Submissions', () => {
	it('stores normalized answers and queues only matching targets', async () => {
		const body = report({
			contact: ' person@example.com ', pageUrl: ORIGIN + '/feedback?query=1#heading',
			context: { build: 'test' }, system: { viewport: { width: 800, height: 600 } },
		});
		const response = await submit(body);
		expect(response.status).toBe(201);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('access-control-allow-origin')).toBe(ORIGIN);
		const { id } = await response.json<{ id: string }>();
		const stored = await env.DB.prepare('SELECT * FROM submissions WHERE id=?').bind(id).first();
		expect(stored).toMatchObject({
			id, site_id: 'example', request_id: body.requestId, form_revision: 1, category: 'bug',
			message: 'Example feedback', contact: 'person@example.com', page_url: ORIGIN + '/feedback',
			context: JSON.stringify({ build: 'test' }), system: JSON.stringify({ viewport: { height: 600, width: 800 } }),
		});
		expect(Number(stored?.expires_at) - Number(stored?.created_at)).toBe(30 * 86_400_000);
		expect(await env.DB.prepare('SELECT target_id FROM deliveries WHERE submission_id=? ORDER BY target_id').bind(id).all())
			.toMatchObject({ results: [{ target_id: 'discord' }, { target_id: 'webhook' }] });
		const [, init] = vi.mocked(fetch).mock.calls.find(([url]) => url === VERIFY)!;
		expect(init?.body).toBeInstanceOf(URLSearchParams);
		expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual({
			secret: 'test-turnstile', response: 'test-token', remoteip: expect.stringMatching(/^192\.0\.2\./),
		});
	});

	it('stores a whitespace-only contact as null', async () => {
		const response = await submit(report({ contact: '   ' }));
		expect(response.status).toBe(201);
		const { id } = await response.json<{ id: string }>();
		expect(await env.DB.prepare('SELECT contact FROM submissions WHERE id=?').bind(id).first()).toEqual({ contact: null });
	});

	it('rejects disallowed or missing origins before verification', async () => {
		const response = await submit(report(), 'example', 'https://other.example.com');
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: 'origin_not_allowed' });
		expect(response.headers.has('access-control-allow-origin')).toBe(false);
		const request = post(JSON.stringify(report()));
		request.headers.delete('Origin');
		expect((await exports.default.fetch(request)).status).toBe(403);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([{ success: false }, { action: 'login' }, { hostname: 'other.example.com' }])(
		'rejects verification result %j',
		async result => {
			verification = { ...goodVerification, ...result };
			const response = await submit(report());
			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({ error: 'verification_failed' });
			expect(response.headers.get('access-control-allow-origin')).toBe(ORIGIN);
			expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM submissions').first('count')).toBe(0);
		},
	);

	it('rejects verification for another allowed origin of the same site', async () => {
		verification = { ...goodVerification, hostname: 'localhost' };
		const response = await submit(report());
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: 'verification_failed' });
		expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM submissions').first('count')).toBe(0);
	});

	it('accepts a test-secret result without action or matching hostname, but still requires success', async () => {
		const testEnv = { ...env, TURNSTILE_SECRET: '1x0000000000000000000000000000000AA' };
		verification = { success: true, hostname: 'not-this-site.example' };
		expect((await direct(report(), testEnv)).status).toBe(201);
		verification = { success: false };
		expect((await direct(report(), testEnv)).status).toBe(403);
	});

	it('returns 503 when siteverify is down', async () => {
		unavailable = true;
		const response = await submit(report());
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: 'verification_unavailable' });
	});

	it('returns the original receipt for a verified replay and rejects changed answers', async () => {
		const body = report({ context: { alpha: 'a', beta: 'b' } });
		const first = await submit(body);
		expect(first.status).toBe(201);
		const replay = await submit({ ...body, context: { beta: 'b', alpha: 'a' }, turnstileToken: 'fresh-token' });
		expect(replay.status).toBe(200);
		expect(await replay.json()).toEqual(await first.json());
		const conflict = await submit({ ...body, message: 'Example feedback' });
		expect(conflict.status).toBe(409);
		expect(await conflict.json()).toEqual({ error: 'request_id_conflict' });
		expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM deliveries').first('count')).toBe(2);
	});

	it('returns one receipt for two concurrent submissions', async () => {
		const body = report();
		const responses = await Promise.all([submit(body), submit(body)]);
		expect(responses.map(response => response.status).sort()).toEqual([200, 201]);
		expect(await responses[0].json()).toEqual(await responses[1].json());
		expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM deliveries').first('count')).toBe(2);
	});

	it('rejects a stale form but replays an accepted report after a revision bump', async () => {
		const body = report({ pageUrl: ORIGIN + '/feedback?type=bug' });
		const first = await submit(body);
		expect(first.status).toBe(201);
		const site = getSites(env).get('example')!;
		const revised: SiteConfig = { ...site, revision: 2, pageUrl: 'off' };
		const testEnv = { ...env, SITES: [revised], SUBMIT_LIMITER: undefined };
		const replay = await direct(body, testEnv);
		expect(replay.status).toBe(200);
		expect(await replay.json()).toEqual(await first.json());
		const stale = await direct({ ...body, requestId: crypto.randomUUID() }, testEnv);
		expect(stale.status).toBe(409);
		expect(await stale.json()).toEqual({ error: 'form_changed' });
	});

	it.each([
		[{ message: '   ' }, { error: 'message_required' }],
		[{ category: 'general', message: '' }, { error: 'empty' }],
		[{ rating: { kind: 'thumbs', value: 'up' } }, { error: 'invalid_field', field: 'rating' }],
		[{ category: 'general', system: { language: 'en' } }, { error: 'invalid_field', field: 'system' }],
		[{ extra: 1 }, { error: 'invalid_field', field: 'extra' }],
		[{ pageUrl: 'https://other.example.com/' }, { error: 'invalid_field', field: 'pageUrl' }],
		[{ pageUrl: 'blob:' + ORIGIN + '/feedback' }, { error: 'invalid_field', field: 'pageUrl' }],
		[{ pageUrl: ORIGIN + '/' + 'é'.repeat(400) }, { error: 'invalid_field', field: 'pageUrl' }],
	])('rejects invalid answers %j', async (overrides, error) => {
		const response = await submit(report(overrides));
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual(error);
	});

	it('rejects a page URL when the mode is off', async () => {
		const response = await submit(report({ pageUrl: ORIGIN + '/' }), 'other');
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: 'invalid_field', field: 'pageUrl' });
	});

	it('stores the full page URL without credentials', async () => {
		const site = getSites(env).get('example')!;
		const testEnv = { ...env, SITES: [{ ...site, pageUrl: 'full' }], SUBMIT_LIMITER: undefined };
		const response = await direct(report({ pageUrl: 'https://user:pw@example.com/x?query=1#heading' }), testEnv);
		expect(response.status).toBe(201);
		const { id } = await response.json<{ id: string }>();
		expect(await env.DB.prepare('SELECT page_url FROM submissions WHERE id=?').bind(id).first('page_url'))
			.toBe(ORIGIN + '/x?query=1#heading');
	});

	it('stores redacted page URLs in path and full mode', async () => {
		const site = getSites(env).get('example')!;
		for (const [pageUrl, expected] of [['path', ORIGIN + '/teams/invite/*'], ['full', ORIGIN + '/teams/invite/*?ref=mail#top']]) {
			const testEnv = { ...env, SITES: [{ ...site, pageUrl, redactPaths: ['/teams/invite/*'] }], SUBMIT_LIMITER: undefined };
			const response = await direct(report({ pageUrl: ORIGIN + '/teams/invite/secret-token?ref=mail#top' }), testEnv);
			expect(response.status).toBe(201);
			const { id } = await response.json<{ id: string }>();
			expect(await env.DB.prepare('SELECT page_url FROM submissions WHERE id=?').bind(id).first('page_url')).toBe(expected);
		}
	});

	it('caps the declared and actual body size before verification', async () => {
		const streamed = post(new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(16_384));
				controller.enqueue(new Uint8Array(1));
				controller.close();
			},
		}));
		expect(streamed.headers.has('content-length')).toBe(false);
		const oversized = [post('{}', 'example', ORIGIN, { 'content-length': '16385' }), streamed];
		for (const request of oversized) {
			const response = await worker.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(413);
			expect(await response.json()).toEqual({ error: 'too_large' });
		}
		expect(fetch).not.toHaveBeenCalled();
	});

	it('reports malformed JSON and skips work when rate limited', async () => {
		const malformed = await exports.default.fetch(post('{'));
		expect(malformed.status).toBe(400);
		expect(await malformed.json()).toEqual({ error: 'invalid_json' });

		const limit = vi.fn(async (_key: { key: string }) => ({ success: false }));
		const ctx = createExecutionContext();
		const request = post(JSON.stringify(report()));
		const response = await worker.fetch(request, { ...env, SUBMIT_LIMITER: { limit } }, ctx);
		expect(response.status).toBe(429);
		expect(await response.json()).toEqual({ error: 'rate_limited' });
		const key = limit.mock.calls[0][0].key;
		const date = new Date().toISOString().slice(0, 10);
		const bytes = new TextEncoder().encode(`${request.headers.get('CF-Connecting-IP')}:${date}`);
		const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
		expect(key).toBe('example:' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join(''));
		expect(fetch).not.toHaveBeenCalled();
	});
});
