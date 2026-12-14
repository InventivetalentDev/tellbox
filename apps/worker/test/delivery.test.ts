import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.ts';
import { attempt, claim, deliverNow, purge, sweep } from '../src/delivery.ts';
import { getSites } from '../src/sites.ts';

const ORIGIN = 'https://example.com';

let status: number;
let retryAfter: string | undefined;

beforeEach(async () => {
	await env.DB.prepare('DELETE FROM submissions').run();
	status = 204;
	retryAfter = undefined;
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, _init) => {
		const url = new URL(String(input));
		if (url.origin !== ORIGIN || !['/discord', '/webhook', '/slack', '/ntfy'].includes(url.pathname)) {
			throw new Error('Unexpected outbound request');
		}
		return new Response(null, { status, headers: retryAfter ? { 'Retry-After': retryAfter } : undefined });
	});
});
afterEach(() => vi.restoreAllMocks());

async function addDelivery(target = 'discord', options: { expiresAt?: number; attempts?: number; leaseExpiresAt?: number } = {}) {
	const id = crypto.randomUUID();
	const submissionId = crypto.randomUUID();
	const now = Date.now();
	const { expiresAt = now + 86_400_000, attempts = 0, leaseExpiresAt } = options;
	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO submissions (id, site_id, request_id, content_hash, form_revision, created_at, expires_at,
			 category, rating_kind, rating, message, contact, page_url, context, system)
			 VALUES (?, 'example', ?, 'test', 1, ?, ?, 'bug', 'thumbs', 1, ?, ?, ?, ?, ?)`,
		).bind(submissionId, crypto.randomUUID(), now, expiresAt, 'Feedback <@example> & details', 'visitor@example.com', ORIGIN + '/page',
			JSON.stringify({ version: 'test' }), JSON.stringify({ device: 'private' })),
		env.DB.prepare(
			'INSERT INTO deliveries (id, submission_id, site_id, target_id, due_at, attempts, lease_id, lease_expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
		).bind(id, submissionId, 'example', target, now, attempts, leaseExpiresAt === undefined ? null : crypto.randomUUID(), leaseExpiresAt ?? null),
	]);
	return { id, submissionId, now };
}

async function row(id: string) {
	return env.DB.prepare('SELECT * FROM deliveries WHERE id=?').bind(id).first<{
		state: string; attempts: number; lease_id: string | null; due_at: number; last_error: string | null;
	}>();
}

function wireRequest(path: string) {
	const call = vi.mocked(fetch).mock.calls.find(([input]) => {
		const url = new URL(String(input));
		return url.origin === ORIGIN && url.pathname === path;
	});
	expect(call).toBeDefined();
	const [input, init] = call!;
	expect(init?.method).toBe('POST');
	expect(init?.redirect).toBe('manual');
	expect(init?.signal).toBeInstanceOf(AbortSignal);
	return { url: new URL(String(input)), body: String(init?.body), headers: new Headers(init?.headers) };
}

describe('Delivery', () => {
	it('marks Discord sent and disables mentions without forwarding contact or system data', async () => {
		const { id, submissionId, now } = await addDelivery();
		const testEnv = { ...env, DISCORD_WEBHOOK_URL: ORIGIN + '/discord?thread_id=123&wait=false' };
		await deliverNow(testEnv, [id]);
		expect(await row(id)).toMatchObject({ state: 'sent', attempts: 1, lease_id: null, lease_expires_at: null, sent_at: expect.any(Number) });
		const { url, body } = wireRequest('/discord');
		expect(url.searchParams.getAll('wait')).toEqual(['true']);
		expect(url.searchParams.get('thread_id')).toBe('123');
		expect(JSON.parse(body)).toEqual({
			allowed_mentions: { parse: [] },
			embeds: [{
				title: 'Bug · example', description: String.raw`Feedback \<@example\> & details`,
				url: `https://feedback.example.com/admin/submissions/${submissionId}`,
				fields: [{ name: 'Rating', value: 'Up' }, { name: 'Page', value: String.raw`https\://example.com/page` }],
				footer: { text: submissionId }, timestamp: new Date(now).toISOString(),
			}],
		});
		expect(body).not.toContain('visitor@example.com');
		expect(body).not.toContain('private');
	});

	it('keeps a Discord delivery sent when canceling its response body fails', async () => {
		const { id } = await addDelivery();
		const cancel = vi.fn(() => { throw new Error('Cancel failed'); });
		vi.mocked(fetch).mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 200 }));
		await deliverNow(env, [id]);
		expect(cancel).toHaveBeenCalledOnce();
		expect(await row(id)).toMatchObject({ state: 'sent', attempts: 1, lease_id: null });
	});

	it('escapes links and formatting in the Discord message', async () => {
		const { id, submissionId } = await addDelivery();
		await env.DB.prepare('UPDATE submissions SET message=? WHERE id=?')
			.bind('[x](https://evil.example) **bold**', submissionId).run();
		await deliverNow(env, [id]);
		const { body } = wireRequest('/discord');
		expect(JSON.parse(body).embeds[0].description).toBe(String.raw`\[x\]\(https\://evil.example\) \*\*bold\*\*`);
	});

	it('caps the Discord title at 256 characters', async () => {
		const { id } = await addDelivery();
		const site = getSites(env).get('example')!;
		const label = 'a'.repeat(250);
		const categories = site.categories.map(category => category.id === 'bug' ? { ...category, label: { en: label } } : category);
		await deliverNow({ ...env, SITES: [{ ...site, categories }] }, [id]);
		const { body } = wireRequest('/discord');
		expect(JSON.parse(body).embeds[0].title).toBe(label + ' · ex…');
	});

	it('truncates a 2000-character page URL in the Discord embed', async () => {
		const { id, submissionId } = await addDelivery();
		const pageUrl = ORIGIN + '/' + 'a'.repeat(1999 - ORIGIN.length);
		await env.DB.prepare('UPDATE submissions SET page_url=? WHERE id=?').bind(pageUrl, submissionId).run();
		await deliverNow(env, [id]);
		const { body } = wireRequest('/discord');
		const escaped = pageUrl.replace(':', '\\:');
		expect(JSON.parse(body).embeds[0].fields).toContainEqual({ name: 'Page', value: escaped.slice(0, 1023) + '…' });
	});

	it('keeps a 503 pending with exponential backoff and jitter', async () => {
		status = 503;
		const { id } = await addDelivery();
		const before = Date.now();
		await deliverNow(env, [id]);
		const pending = await row(id);
		expect(pending).toMatchObject({ state: 'pending', attempts: 1, lease_id: null, last_error: 'http_503' });
		expect(pending!.due_at).toBeGreaterThanOrEqual(before + 60_000);
		expect(pending!.due_at).toBeLessThanOrEqual(Date.now() + 66_000);
	});

	it('honors a longer Retry-After in seconds', async () => {
		status = 429;
		retryAfter = '120';
		const { id } = await addDelivery();
		const before = Date.now();
		await deliverNow(env, [id]);
		expect((await row(id))!.due_at).toBeGreaterThanOrEqual(before + 120_000);
		expect((await row(id))!.due_at).toBeLessThanOrEqual(Date.now() + 120_000);
	});

	it('honors a Retry-After HTTP date one hour ahead', async () => {
		status = 429;
		const { id } = await addDelivery();
		const before = Date.now();
		retryAfter = new Date(before + 3_600_000).toUTCString();
		const retryAt = Date.parse(retryAfter);
		await deliverNow(env, [id]);
		const { due_at } = (await row(id))!;
		expect(due_at).toBeGreaterThanOrEqual(retryAt);
		expect(due_at).toBeLessThanOrEqual(retryAt + Date.now() - before);
	});

	it('caps a year-long Retry-After at two hours', async () => {
		status = 429;
		retryAfter = '31536000';
		const { id } = await addDelivery();
		const before = Date.now();
		await deliverNow(env, [id]);
		const pending = await row(id);
		expect(pending).toMatchObject({ state: 'pending', attempts: 1 });
		expect(pending!.due_at).toBeGreaterThanOrEqual(before + 7_200_000);
		expect(pending!.due_at).toBeLessThanOrEqual(Date.now() + 7_200_000);
	});

	it.each([301, 404])('fails HTTP %i without a retry', async code => {
		status = code;
		const { id } = await addDelivery();
		await deliverNow(env, [id]);
		expect(await row(id)).toMatchObject({ state: 'failed', attempts: 1, lease_id: null, last_error: `http_${code}` });
	});

	it('marks the fifth retryable failure terminal', async () => {
		status = 503;
		const { id } = await addDelivery('discord', { attempts: 4 });
		await deliverNow(env, [id]);
		expect(await row(id)).toMatchObject({ state: 'failed', attempts: 5, lease_id: null, last_error: 'http_503' });
	});

	it('claims an expired lease once and only lets its current holder write', async () => {
		const { id, now } = await addDelivery();
		const first = await claim(env, id, now);
		expect(first).not.toBeNull();
		expect(await claim(env, id, now)).toBeNull();
		const second = await claim(env, id, now + 120_001);
		expect(second?.lease_id).not.toBe(first?.lease_id);
		await attempt(env, first!);
		expect(await row(id)).toMatchObject({ state: 'pending', attempts: 2, lease_id: second!.lease_id });
		await attempt(env, second!);
		expect(await row(id)).toMatchObject({ state: 'sent', attempts: 2, lease_id: null });
	});

	it('sweeps first attempts and expired leases but fails expired fifth attempts', async () => {
		const first = await addDelivery();
		const expired = Date.now() - 10;
		const retry = await addDelivery('discord', { attempts: 3, leaseExpiresAt: expired });
		const exhausted = await addDelivery('discord', { attempts: 5, leaseExpiresAt: expired });
		await sweep(env, Date.now());
		expect(await row(first.id)).toMatchObject({ state: 'sent', attempts: 1 });
		expect(await row(retry.id)).toMatchObject({ state: 'sent', attempts: 4 });
		expect(await row(exhausted.id)).toMatchObject({ state: 'failed', attempts: 5, lease_id: null, last_error: 'lease_expired' });
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('fails a removed target without an outbound request', async () => {
		const { id } = await addDelivery('removed');
		await deliverNow(env, [id]);
		expect(await row(id)).toMatchObject({ state: 'failed', lease_id: null, last_error: 'target_removed' });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('fails when a required target secret is missing', async () => {
		const { id } = await addDelivery('ntfy');
		await deliverNow({ ...env, NTFY_TOKEN: undefined } as WorkerEnv, [id]);
		expect(await row(id)).toMatchObject({ state: 'failed', last_error: 'missing_secret' });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('signs the default webhook summary over the exact request body', async () => {
		const { id, submissionId, now } = await addDelivery('webhook');
		await deliverNow(env, [id]);
		const { headers, body } = wireRequest('/webhook');
		expect(headers.get('content-type')).toBe('application/json');
		expect(headers.get('tellbox-delivery')).toBe(id);
		expect(JSON.parse(body)).toEqual({
			deliveryId: id, siteId: 'example',
			submission: { id: submissionId, createdAt: now, category: 'bug', rating: { kind: 'thumbs', value: 1 } },
		});
		const match = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(headers.get('tellbox-signature') ?? '');
		expect(match).not.toBeNull();
		const [, timestamp, signature] = match!;
		expect(Math.abs(Number(timestamp) - Math.floor(Date.now() / 1000))).toBeLessThanOrEqual(1);
		const encoder = new TextEncoder();
		const key = await crypto.subtle.importKey('raw', encoder.encode('test-signing'), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
		const bytes = Uint8Array.from(signature.match(/../g)!, pair => Number.parseInt(pair, 16));
		expect(await crypto.subtle.verify('HMAC', key, bytes, encoder.encode(`${timestamp}.${id}.${body}`))).toBe(true);
	});

	it('formats Slack and ntfy messages for those providers', async () => {
		const slack = await addDelivery('slack');
		const ntfy = await addDelivery('ntfy');
		await deliverNow(env, [slack.id, ntfy.id]);
		const slackBody = JSON.parse(wireRequest('/slack').body);
		expect(slackBody).toMatchObject({ mrkdwn: false, unfurl_links: false, unfurl_media: false });
		const { text } = slackBody;
		expect(text).toContain('Feedback &lt;@example&gt; &amp; details');
		expect(text).toContain('Page: ' + ORIGIN + '/page');
		expect(text.split('\n').at(-1)).toBe(`Viewer: https://feedback.example.com/admin/submissions/${slack.submissionId}`);
		const { headers, body } = wireRequest('/ntfy');
		expect(body).toBe('Feedback <@example> & details\nRating: Up\nPage: ' + ORIGIN + '/page');
		expect(headers.get('Title')).toBe('bug - example');
		expect(headers.get('Tags')).toBe('speech_balloon');
		expect(headers.get('Markdown')).toBe('no');
		expect(headers.get('Authorization')).toBe('Bearer test-ntfy');
		expect(headers.get('Click')).toBe(`https://feedback.example.com/admin/submissions/${ntfy.submissionId}`);
	});

	it.each(['', 'feedback.example.com/admin'])('omits viewer links when ADMIN_URL is %j', async adminUrl => {
		const discord = await addDelivery();
		const slack = await addDelivery('slack');
		const ntfy = await addDelivery('ntfy');
		await deliverNow({ ...env, ADMIN_URL: adminUrl }, [discord.id, slack.id, ntfy.id]);
		expect(JSON.parse(wireRequest('/discord').body).embeds[0]).not.toHaveProperty('url');
		expect(JSON.parse(wireRequest('/slack').body).text.split('\n').at(-1)).toBe(new Date(slack.now).toISOString());
		expect(wireRequest('/ntfy').headers.has('Click')).toBe(false);
	});

	it('keeps the ntfy summary body to category and rating', async () => {
		const { id } = await addDelivery('ntfy');
		const site = getSites(env).get('example')!;
		const targets = site.targets.map(target => target.id === 'ntfy' ? { ...target, payload: 'summary' } : target);
		await deliverNow({ ...env, SITES: [{ ...site, targets }] }, [id]);
		expect(wireRequest('/ntfy').body).toBe('bug · Up');
	});

	it('includes normalized answers in a full webhook while omitting contact and system', async () => {
		const { id } = await addDelivery('webhook');
		const site = getSites(env).get('example')!;
		const targets = site.targets.map(target => target.id === 'webhook' ? { ...target, payload: 'full' } : target);
		await deliverNow({ ...env, SITES: [{ ...site, targets }] }, [id]);
		expect(JSON.parse(wireRequest('/webhook').body).submission).toEqual({
			id: expect.any(String), createdAt: expect.any(Number), category: 'bug', rating: { kind: 'thumbs', value: 1 },
			message: 'Feedback <@example> & details', pageUrl: ORIGIN + '/page', context: { version: 'test' },
		});
	});
});

describe('Retention', () => {
	it('deletes expired submissions and cascades to their deliveries', async () => {
		const expired = await addDelivery('discord', { expiresAt: Date.now() - 1000 });
		const current = await addDelivery();
		await purge(env, Date.now());
		const { results } = await env.DB.prepare('SELECT id FROM submissions').all();
		expect(results).toEqual([{ id: current.submissionId }]);
		expect(await row(expired.id)).toBeNull();
		expect(await row(current.id)).not.toBeNull();
	});

	it('purges expired reports without delivering them in the scheduled handler', async () => {
		const expired = await addDelivery('discord', { expiresAt: Date.now() - 1000 });
		const ctx = createExecutionContext();
		worker.scheduled(createScheduledController({ cron: '* * * * *' }), env, ctx);
		await waitOnExecutionContext(ctx);
		expect(fetch).not.toHaveBeenCalled();
		expect(await row(expired.id)).toBeNull();
		expect(await env.DB.prepare('SELECT id FROM submissions WHERE id=?').bind(expired.submissionId).first()).toBeNull();
	});
});
