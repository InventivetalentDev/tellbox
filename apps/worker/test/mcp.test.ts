import { createExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { Client, StreamableHTTPClientTransport, type CallToolResult } from '@modelcontextprotocol/client';
import { SignJWT, type JWK } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.ts';

const ENDPOINT = new URL('https://worker.example.com/mcp');
const ISSUER = 'https://test.cloudflareaccess.com';
const AUDIENCE = 'test-aud';
const CERTS = ISSUER + '/cdn-cgi/access/certs';
const ASSERTION = 'Cf-Access-Jwt-Assertion';
const NOW = Date.UTC(2026, 11, 4, 12, 30);
const DAY = 86_400_000;
const LONG_MESSAGE = 'a'.repeat(499) + '🙂 continued';
const PAGE_URL = 'https://example.com/feedback';
const CONTACT = 'visitor@example.com';
const CONTEXT = { version: 'test' };
const SYSTEM = { viewport: { width: 800, height: 600 } };

let jwk: JWK;
let signingKey: CryptoKey;
let token: string;

// Shaped like a service-token assertion: common_name and no email, as agents connect with service tokens.
function sign(audience = AUDIENCE) {
	return new SignJWT({
		iss: ISSUER, aud: audience, exp: Math.floor(Date.now() / 1000) + 3600, common_name: 'agent.access',
	}).setProtectedHeader({ alg: 'RS256', kid: 'test' }).sign(signingKey);
}

beforeAll(async () => {
	const pair = await crypto.subtle.generateKey({
		name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
		publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
	}, true, ['sign', 'verify']) as CryptoKeyPair;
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

async function addSubmission({
	id = crypto.randomUUID(), site = 'example', category = 'bug', status = 'new',
	createdAt = NOW, message = LONG_MESSAGE,
} = {}) {
	await env.DB.prepare(
		`INSERT INTO submissions (id, site_id, request_id, content_hash, form_revision, created_at, expires_at,
		 category, rating_kind, rating, message, contact, page_url, context, system, status)
		 VALUES (?, ?, ?, 'test', 1, ?, ?, ?, 'thumbs', 1, ?, ?, ?, ?, ?, ?)`,
	).bind(id, site, crypto.randomUUID(), createdAt, createdAt + DAY, category, message, CONTACT, PAGE_URL,
		JSON.stringify(CONTEXT), JSON.stringify(SYSTEM), status).run();
	return id;
}

async function addDeliveries(id: string) {
	const insert = (target: string, state: string, attempts: number, lastError: string | null, sentAt: number | null) =>
		env.DB.prepare(
			`INSERT INTO deliveries (id, submission_id, site_id, target_id, state, due_at, attempts, last_error, sent_at)
			 VALUES (?, ?, 'example', ?, ?, ?, ?, ?, ?)`,
		).bind(crypto.randomUUID(), id, target, state, NOW + 60_000, attempts, lastError, sentAt);
	await env.DB.batch([
		insert('discord', 'sent', 1, null, NOW),
		insert('ntfy', 'pending', 1, 'http_429', null),
		insert('slack', 'failed', 2, 'http_404', null),
	]);
}

function jsonResult(result: CallToolResult): unknown {
	expect(result.isError).toBeFalsy();
	expect(result.content).toHaveLength(1);
	const content = result.content?.[0];
	if (content?.type !== 'text') throw new Error('Expected tool text content');
	return JSON.parse(content.text);
}

describe('MCP access', () => {
	it.each(['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD'])('returns a plain 404 when %s is empty', async binding => {
		const request = new Request(ENDPOINT, { headers: { [ASSERTION]: token } });
		const response = await worker.fetch(request, { ...env, [binding]: '' }, createExecutionContext());
		expect(response.status).toBe(404);
		expect(response.headers.get('content-type')).toBe('text/plain;charset=UTF-8');
		expect(await response.text()).toBe('Not found');
	});

	it('returns a plain 403 without the assertion', async () => {
		const response = await exports.default.fetch(ENDPOINT);
		expect(response.status).toBe(403);
		expect(response.headers.get('content-type')).toBe('text/plain;charset=UTF-8');
		expect(await response.text()).toBe('Forbidden');
	});

	it('returns a 403 for a token with the wrong audience', async () => {
		const response = await exports.default.fetch(ENDPOINT, { headers: { [ASSERTION]: await sign('wrong-aud') } });
		expect(response.status).toBe(403);
		expect(await response.text()).toBe('Forbidden');
	});

	it.each([
		['another origin', 'https://other.example.com', 403],
		['the same origin', ENDPOINT.origin, 200],
	])('answers %s in the Origin header with %i', async (_, origin, status) => {
		const response = await exports.default.fetch(ENDPOINT, {
			method: 'POST',
			headers: {
				[ASSERTION]: token, Origin: origin,
				'content-type': 'application/json', accept: 'application/json, text/event-stream',
			},
			body: JSON.stringify({
				jsonrpc: '2.0', id: 1, method: 'initialize',
				params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
			}),
		});
		expect(response.status).toBe(status);
		await response.body?.cancel();
	});
});

describe('MCP tools', () => {
	let client: Client;

	beforeEach(async () => {
		client = new Client({ name: 'test', version: '1.0.0' });
		await client.connect(new StreamableHTTPClientTransport(ENDPOINT, {
			fetch: (url, init) => {
				const headers = new Headers(init?.headers);
				headers.set(ASSERTION, token);
				return exports.default.fetch(url, { ...init, headers });
			},
		}));
	});
	afterEach(async () => client.close());

	function call(name: string, args: Record<string, unknown> = {}) {
		return client.callTool({ name, arguments: args });
	}

	it('lists exactly the three feedback tools', async () => {
		const { tools } = await client.listTools();
		expect(tools.map(tool => tool.name).sort()).toEqual(['get_feedback', 'list_feedback', 'set_feedback_status']);
	});

	it('lists new feedback by default with a truncated message and delivery counts', async () => {
		const id = await addSubmission();
		await addSubmission({ status: 'done' });
		await addDeliveries(id);

		expect(jsonResult(await call('list_feedback'))).toEqual({
			items: [{
				id, site: 'example', category: 'bug', status: 'new', createdAt: new Date(NOW).toISOString(),
				rating: { kind: 'thumbs', value: 'up' }, message: 'a'.repeat(499) + '🙂', messageTruncated: true,
				pageUrl: PAGE_URL, deliveries: { sent: 1, failed: 1, pending: 1 },
			}],
			nextOffset: null,
		});
	});

	it('filters by site, category, status, and inclusive date or datetime', async () => {
		const id = await addSubmission({ status: 'done' });
		await addSubmission({ status: 'done', site: 'other' });
		await addSubmission({ status: 'done', category: 'idea' });
		await addSubmission({ status: 'done', createdAt: NOW - DAY });
		await addSubmission();

		for (const since of ['2026-12-04', '2026-12-04T13:30:00+01:00']) {
			expect(jsonResult(await call('list_feedback', { site: 'example', category: 'bug', status: 'done', since })))
				.toMatchObject({ items: [{ id }], nextOffset: null });
		}
	});

	it('pages in descending timestamp and ID order across statuses', async () => {
		const older = await addSubmission({ createdAt: NOW - 1 });
		const first = await addSubmission({ id: '00000000-0000-0000-0000-000000000002', status: 'done', message: 'Short' });
		const second = await addSubmission({ id: '00000000-0000-0000-0000-000000000001' });

		expect(jsonResult(await call('list_feedback', { status: 'all', limit: 1 })))
			.toMatchObject({ items: [{ id: first, message: 'Short', messageTruncated: false }], nextOffset: 1 });
		expect(jsonResult(await call('list_feedback', { status: 'all', limit: 1, offset: 1 })))
			.toMatchObject({ items: [{ id: second }], nextOffset: 2 });
		expect(jsonResult(await call('list_feedback', { status: 'all', limit: 1, offset: 2 })))
			.toMatchObject({ items: [{ id: older }], nextOffset: null });
	});

	it.each([['site', 'unconfigured'], ['since', 'yesterday']])('reports an invalid %s as a tool error', async (field, value) => {
		expect(await call('list_feedback', { [field]: value })).toMatchObject({
			isError: true, content: [{ type: 'text', text: expect.stringContaining(field) }],
		});
	});

	it('gets one submission with its full message, parsed objects, deliveries, and viewer link', async () => {
		const id = await addSubmission();
		await addDeliveries(id);
		const result = await call('get_feedback', { id });
		const detail = jsonResult(result);
		expect(detail).toEqual({
			id, site: 'example', category: 'bug', status: 'new', createdAt: new Date(NOW).toISOString(),
			expiresAt: new Date(NOW + DAY).toISOString(), formRevision: 1, rating: { kind: 'thumbs', value: 'up' },
			message: LONG_MESSAGE, pageUrl: PAGE_URL, context: CONTEXT, system: SYSTEM,
			deliveries: [
				{
					target: 'discord', state: 'sent', attempts: 1, lastError: null,
					sentAt: new Date(NOW).toISOString(), nextDueAt: null,
				},
				{
					target: 'ntfy', state: 'pending', attempts: 1, lastError: 'http_429',
					sentAt: null, nextDueAt: new Date(NOW + 60_000).toISOString(),
				},
				{ target: 'slack', state: 'failed', attempts: 2, lastError: 'http_404', sentAt: null, nextDueAt: null },
			],
			viewerUrl: `https://feedback.example.com/admin/submissions/${id}`,
		});
		expect(detail).not.toHaveProperty('contact');
		expect(JSON.stringify(result.content)).not.toContain(CONTACT);
	});

	it('marks feedback done and reopens it', async () => {
		const id = await addSubmission();
		for (const status of ['done', 'new']) {
			expect(jsonResult(await call('set_feedback_status', { id, status }))).toEqual({ id, status });
			expect(await env.DB.prepare('SELECT status FROM submissions WHERE id=?').bind(id).first()).toEqual({ status });
		}
	});

	it.each(['get_feedback', 'set_feedback_status'])('reports missing submissions from %s as tool errors', async name => {
		const id = crypto.randomUUID();
		expect(await call(name, name === 'get_feedback' ? { id } : { id, status: 'done' })).toMatchObject({
			isError: true, content: [{ type: 'text', text: 'Submission not found' }],
		});
	});
});
