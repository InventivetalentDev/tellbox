import { createExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { SignJWT, type JWK } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.ts';

const ORIGIN = 'https://worker.example.com';
const ISSUER = 'https://test.cloudflareaccess.com';
const AUDIENCE = 'test-aud';
const CERTS = ISSUER + '/cdn-cgi/access/certs';
const NOW = Date.UTC(2026, 11, 4, 12, 30);
const submissionPath = (id: string) => '/admin/submissions/' + id;

let jwk: JWK;
let signingKey: CryptoKey;
let token: string;

function keyPair() {
	return crypto.subtle.generateKey({
		name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
		publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
	}, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;
}

function sign(claims = {}, key = signingKey) {
	return new SignJWT({
		iss: ISSUER, aud: AUDIENCE, email: 'owner@example.com', exp: Math.floor(Date.now() / 1000) + 3600, ...claims,
	}).setProtectedHeader({ alg: 'RS256', kid: 'test' }).sign(key);
}

beforeAll(async () => {
	const pair = await keyPair();
	signingKey = pair.privateKey;
	jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid: 'test' };
	token = await sign();
});

beforeEach(async () => {
	await env.DB.prepare('DELETE FROM submissions').run();
	vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
		if (String(input) !== CERTS) throw new Error('Unexpected outbound request');
		return Response.json({ keys: [jwk] });
	});
});
afterEach(() => vi.restoreAllMocks());

function request(path = '/admin', init?: RequestInit): Request {
	const headers = new Headers(init?.headers);
	headers.set('Cf-Access-Jwt-Assertion', token);
	return new Request(ORIGIN + path, { ...init, headers });
}

function post(path: string, origin: string | null, form?: Record<string, string>) {
	const headers = new Headers();
	if (origin !== null) headers.set('Origin', origin);
	return exports.default.fetch(request(path, {
		method: 'POST', redirect: 'manual', headers, body: form && new URLSearchParams(form),
	}));
}

function insert(id: string, createdAt: number, {
	site = 'example', category = 'bug', status = 'new', message = 'Feedback', pageUrl = 'https://example.com/',
} = {}) {
	return env.DB.prepare(
		`INSERT INTO submissions (id, site_id, request_id, content_hash, form_revision, created_at, expires_at,
		 category, rating_kind, rating, message, contact, page_url, context, system, status)
		 VALUES (?, ?, ?, 'test', 1, ?, ?, ?, 'thumbs', 1, ?, 'visitor@example.com', ?, ?, ?, ?)`,
	).bind(id, site, crypto.randomUUID(), createdAt, createdAt + 86_400_000, category, message, pageUrl,
		JSON.stringify({ version: '<release>' }),
		JSON.stringify({ viewport: { width: 800, height: 600 }, screen: { width: 1920, height: 1080 } }),
		status);
}

async function addSubmission(options?: Parameters<typeof insert>[2], createdAt = NOW) {
	const id = crypto.randomUUID();
	await insert(id, createdAt, options).run();
	return id;
}

function addDelivery(id: string) {
	return env.DB.prepare(
		`INSERT INTO deliveries (id, submission_id, site_id, target_id, state, due_at, attempts, last_error)
		 VALUES (?, ?, 'example', 'discord', 'failed', ?, 2, 'http_404')`,
	).bind(crypto.randomUUID(), id, NOW).run();
}

function expectSecurityHeaders(response: Response, type = 'text/html') {
	expect(response.headers.get('content-type')).toBe(type + '; charset=utf-8');
	expect(response.headers.get('content-security-policy')).toBe(
		"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
	);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('referrer-policy')).toBe('same-origin');
	expect(response.headers.get('x-content-type-options')).toBe('nosniff');
}

describe('Admin access', () => {
	it.each(['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD'])('returns a plain 404 when %s is empty', async binding => {
		const response = await worker.fetch(request(), { ...env, [binding]: '' }, createExecutionContext());
		expect(response.status).toBe(404);
		expectSecurityHeaders(response, 'text/plain');
		expect(await response.text()).toBe('Not found');
	});

	it('rejects a request without the assertion header even when its cookie has a valid token', async () => {
		const response = await exports.default.fetch(ORIGIN + '/admin', {
			headers: { Cookie: 'CF_Authorization=' + token },
		});
		expect(response.status).toBe(403);
		expectSecurityHeaders(response, 'text/plain');
		expect(await response.text()).toBe('Forbidden');
	});

	it.each([
		['wrong audience', { aud: 'wrong-aud' }],
		['wrong issuer', { iss: 'https://wrong.cloudflareaccess.com' }],
		['expired', { exp: 1 }],
		['not yet valid', { nbf: Math.floor(Date.now() / 1000) + 600 }],
	])('rejects a token that is %s', async (_label, claims) => {
		const url = ORIGIN + '/admin';
		const response = await exports.default.fetch(url, { headers: { 'Cf-Access-Jwt-Assertion': await sign(claims) } });
		expect(response.status).toBe(403);
	});

	it('rejects a service-token assertion without an email claim', async () => {
		const response = await exports.default.fetch(ORIGIN + '/admin', {
			headers: { 'Cf-Access-Jwt-Assertion': await sign({ email: undefined, common_name: 'agent.access' }) },
		});
		expect(response.status).toBe(403);
	});

	it('rejects a token signed by a different key', async () => {
		const { privateKey } = await keyPair();
		const response = await exports.default.fetch(ORIGIN + '/admin', {
			headers: { 'Cf-Access-Jwt-Assertion': await sign({}, privateKey) },
		});
		expect(response.status).toBe(403);
	});

	it('accepts an audience array and a configured team domain with a trailing slash', async () => {
		const req = request();
		req.headers.set('Cf-Access-Jwt-Assertion', await sign({ aud: ['another-app', AUDIENCE] }));
		const response = await worker.fetch(req, { ...env, ACCESS_TEAM_DOMAIN: ISSUER + '/' }, createExecutionContext());
		expect(response.status).toBe(200);
		expectSecurityHeaders(response);
	});
});

describe('Admin viewer', () => {
	it('sorts newest first with an ID tie-break, shows delivery totals, and defaults to new', async () => {
		const old = await addSubmission({ message: 'Older feedback' }, NOW - 60_000);
		const first = await addSubmission({ message: 'Newer feedback' });
		const second = await addSubmission({ message: 'Also recent' });
		await addSubmission({ status: 'done' }, NOW + 60_000);
		await addDelivery(first);

		const response = await exports.default.fetch(request('/admin?site=bogus&category=bogus&status=bogus&page=1.5'));
		expect(response.status).toBe(200);
		const html = await response.text();
		const newest = [first, second].sort().reverse();
		expect(Array.from(html.matchAll(/href="\/admin\/submissions\/([^"]+)"/g), match => match[1]))
			.toEqual([...newest, old]);
		expect(html).toContain('2026-12-04 12:30');
		expect(html).toContain('1 failed');
	});

	it('filters by site, category, and status', async () => {
		const visible = await addSubmission({ site: 'other', category: 'general', status: 'done' });
		const hidden = await Promise.all([
			addSubmission({ site: 'other', category: 'general' }),
			addSubmission({ site: 'other', status: 'done' }),
			addSubmission({ category: 'general', status: 'done' }),
		]);
		const response = await exports.default.fetch(request('/admin?site=other&category=general&status=done'));
		const html = await response.text();
		expect(html).toContain(submissionPath(visible));
		for (const id of hidden) expect(html).not.toContain(submissionPath(id));

		const all = await exports.default.fetch(request('/admin?site=other&category=general&status=all'));
		expect(await all.text()).toContain(submissionPath(hidden[0]));
	});

	it('paginates at 50 and keeps the filters in both links', async () => {
		const ids = Array.from({ length: 51 }, () => crypto.randomUUID());
		await env.DB.batch(ids.map((id, i) => insert(id, NOW + i, { site: 'other', status: 'done' })));
		const path = '/admin?site=other&category=bug&status=done';
		const pageOne = await exports.default.fetch(request(path));
		const first = await pageOne.text();
		expect(first.match(/href="\/admin\/submissions\//g)).toHaveLength(50);
		expect(first).not.toContain(submissionPath(ids[0]));
		expect(first).toContain('href="/admin?site=other&amp;category=bug&amp;status=done&amp;page=2">Older</a>');
		expect(first).not.toContain('>Newer</a>');

		const pageTwo = await exports.default.fetch(request(path + '&page=2'));
		const second = await pageTwo.text();
		expect(second).toContain(submissionPath(ids[0]));
		expect(second.match(/href="\/admin\/submissions\//g)).toHaveLength(1);
		expect(second).toContain('href="/admin?site=other&amp;category=bug&amp;status=done&amp;page=1">Newer</a>');
		expect(second).not.toContain('>Older</a>');
	});

	it('shows the empty state when no submissions match', async () => {
		const response = await exports.default.fetch(request());
		expect(await response.text()).toContain('No submissions match these filters.');
	});

	it('escapes the list and detail message and renders a non-HTTP page URL as text', async () => {
		const id = await addSubmission({ message: '<script>example</script>\n' + 'x'.repeat(140), pageUrl: 'javascript:example()' });
		const list = await exports.default.fetch(request());
		const detail = await exports.default.fetch(request(submissionPath(id)));
		const listHtml = await list.text();
		const detailHtml = await detail.text();
		for (const html of [listHtml, detailHtml]) {
			expect(html).toContain('&lt;script&gt;example&lt;/script&gt;');
			expect(html).not.toContain('<script>');
		}
		expect(listHtml).toContain('&lt;/script&gt; ');
		expect(listHtml).not.toContain('x'.repeat(140));
		expect(detailHtml).toContain('&lt;/script&gt;\n' + 'x'.repeat(140));
		expect(detailHtml).toContain('javascript:example()');
		expect(detailHtml).not.toContain('href="javascript:');
	});

	it('shows the submission details and delivery attempts', async () => {
		const id = await addSubmission();
		await addDelivery(id);
		const response = await exports.default.fetch(request(submissionPath(id)));
		expect(response.status).toBe(200);
		const html = await response.text();
		for (const text of ['<h2>Deliveries</h2>', '<td>discord</td>', '<td>failed</td>', '<td>2</td>', '<td>http_404</td>',
			'mailto:visitor@example.com', 'href="https://example.com/"', '&lt;release&gt;', '800×600', '1920×1080',
			'👍', 'Mark done', 'Delete permanently']) {
			expect(html).toContain(text);
		}
	});

	it('changes status on same-origin POST and redirects to the detail page', async () => {
		const id = await addSubmission();
		const detail = submissionPath(id);
		for (const status of ['done', 'new']) {
			const response = await post(detail + '/status', ORIGIN, { status });
			expect(response.status).toBe(303);
			expect(response.headers.get('location')).toBe(detail);
			expectSecurityHeaders(response);
			expect(await env.DB.prepare('SELECT status FROM submissions WHERE id=?').bind(id).first('status')).toBe(status);
			const updated = await exports.default.fetch(request(detail));
			expect(await updated.text()).toContain(status === 'done' ? '>Reopen</button>' : '>Mark done</button>');
		}
	});

	it.each([null, 'https://other.example.com'])('rejects a status POST with Origin %s', async origin => {
		const id = await addSubmission();
		const response = await post(submissionPath(id) + '/status', origin, { status: 'done' });
		expect(response.status).toBe(403);
		expectSecurityHeaders(response, 'text/plain');
		expect(await env.DB.prepare('SELECT status FROM submissions WHERE id=?').bind(id).first('status')).toBe('new');
	});

	it('rejects invalid status, unknown paths and wrong methods', async () => {
		const id = await addSubmission();
		const path = submissionPath(id);
		expect((await post(path + '/status', ORIGIN, { status: 'all' })).status).toBe(400);
		expect((await exports.default.fetch(request(path + '/unknown'))).status).toBe(404);
		const wrongMethod = await exports.default.fetch(request(path + '/status'));
		expect(wrongMethod.status).toBe(405);
		expect(wrongMethod.headers.get('allow')).toBe('POST');
	});

	it('deletes the submission and its deliveries and redirects to the list', async () => {
		const id = await addSubmission();
		await addDelivery(id);
		const response = await post(submissionPath(id) + '/delete', ORIGIN);
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe('/admin');
		expect(await env.DB.prepare('SELECT id FROM submissions WHERE id=?').bind(id).first()).toBeNull();
		expect(await env.DB.prepare('SELECT id FROM deliveries WHERE submission_id=?').bind(id).first()).toBeNull();
	});

	it('returns 404 for unknown or non-UUID IDs', async () => {
		const path = submissionPath(crypto.randomUUID());
		for (const missing of [path, submissionPath('invalid-id')]) {
			const response = await exports.default.fetch(request(missing));
			expect(response.status).toBe(404);
			expectSecurityHeaders(response);
		}
		expect((await post(path + '/status', ORIGIN, { status: 'done' })).status).toBe(404);
		expect((await post(path + '/delete', ORIGIN)).status).toBe(404);
	});

	it('returns a 500 page with the admin headers when list rendering fails', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const response = await worker.fetch(request(), { ...env, SITES: null }, createExecutionContext());
		expect(response.status).toBe(500);
		expectSecurityHeaders(response);
		expect(logged).toHaveBeenCalledWith(JSON.stringify({
			message: 'Admin request failed', path: '/admin',
			error: { name: 'Error', message: 'Invalid SITES array' },
		}));
	});
});
