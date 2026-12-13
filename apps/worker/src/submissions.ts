import { deliverNow } from './delivery.ts';
import { isObject, readSecret, type SiteConfig } from './sites.ts';

const MAX_BYTES = 16_384;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

type Envelope = {
	requestId: string;
	formRevision: number;
	category: string;
	turnstileToken: string;
	message?: string;
	rating?: { kind: string; value: string | number };
	contact?: string;
	pageUrl?: string;
	context?: Record<string, unknown>;
	system?: Record<string, unknown>;
};

export function json(body: unknown, status: number): Response {
	return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

export function cors(response: Response, origin: string | undefined): Response {
	if (origin !== undefined) {
		response.headers.set('access-control-allow-origin', origin);
		response.headers.append('vary', 'Origin');
	}
	return response;
}

export function preflight(origin: string | undefined): Response {
	if (origin === undefined) return json({ error: 'origin_not_allowed' }, 403);
	return new Response(null, {
		status: 204,
		headers: {
			'access-control-allow-methods': 'GET, POST',
			'access-control-allow-headers': 'content-type',
			'access-control-max-age': '86400',
		},
	});
}

const invalid = (field: string) => json({ error: 'invalid_field', field }, 400);

function invalidEnvelope(raw: unknown): string | undefined {
	if (!isObject(raw)) return 'body';
	const allowed = ['requestId', 'formRevision', 'category', 'turnstileToken', 'message', 'rating', 'contact', 'pageUrl', 'context', 'system'];
	const unknown = Object.keys(raw).find(key => !allowed.includes(key));
	if (unknown !== undefined) return unknown;
	if (typeof raw.requestId !== 'string' || !UUID.test(raw.requestId)) return 'requestId';
	if (!Number.isInteger(raw.formRevision)) return 'formRevision';
	if (typeof raw.category !== 'string') return 'category';
	if (typeof raw.turnstileToken !== 'string' || raw.turnstileToken.length > 2048) return 'turnstileToken';
	for (const key of ['message', 'contact', 'pageUrl']) {
		if (raw[key] !== undefined && typeof raw[key] !== 'string') return key;
	}
	for (const key of ['context', 'system']) {
		if (raw[key] !== undefined && !isObject(raw[key])) return key;
	}
	const rating = raw.rating;
	if (rating !== undefined && (!isObject(rating) || Object.keys(rating).length !== 2 ||
		typeof rating.kind !== 'string' || (typeof rating.value !== 'string' && typeof rating.value !== 'number'))) return 'rating';
}

async function verify(env: WorkerEnv, site: SiteConfig, token: string, ip: string): Promise<Response | undefined> {
	const unavailable = () => json({ error: 'verification_unavailable' }, 503);
	const secret = readSecret(env, site.turnstile.secret);
	if (!secret) return unavailable();

	let result: unknown;
	try {
		const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
			method: 'POST',
			body: new URLSearchParams({ secret, response: token, remoteip: ip }),
			redirect: 'manual',
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) return unavailable();
		result = await response.json();
	} catch {
		return unavailable();
	}
	if (!isObject(result) || result.success !== true || result.action !== 'feedback' ||
		!site.allowedOrigins.some(origin => new URL(origin).hostname === result.hostname)) {
		return json({ error: 'verification_failed' }, 403);
	}
}

async function sha256(value: string): Promise<string> {
	const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
	return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function stableJson(value: unknown): string {
	return JSON.stringify(value, (_key, item) =>
		isObject(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item,
	);
}

function validSystem(system: Record<string, unknown>): boolean {
	return Object.entries(system).every(([key, value]) => {
		switch (key) {
			case 'viewport':
			case 'screen':
				return isObject(value) && Object.keys(value).length === 2 && [value.width, value.height].every(
					size => typeof size === 'number' && Number.isInteger(size) && size >= 1 && size <= 100_000,
				);
			case 'dpr':
				return typeof value === 'number' && value >= 0.1 && value <= 10;
			case 'orientation':
				return value === 'portrait' || value === 'landscape';
			case 'colorScheme':
				return value === 'light' || value === 'dark';
			case 'language':
			case 'browser':
			case 'os':
			case 'device':
				return typeof value === 'string' && value.length <= 64;
			default:
				return false;
		}
	});
}

export async function submit(request: Request, env: WorkerEnv, ctx: ExecutionContext, site: SiteConfig, origin: string | undefined): Promise<Response> {
	if (origin === undefined) return json({ error: 'origin_not_allowed' }, 403);
	const ip = request.headers.get('CF-Connecting-IP') ?? '';
	if (env.SUBMIT_LIMITER) {
		const date = new Date().toISOString().slice(0, 10);
		const key = `${site.id}:${await sha256(`${ip}:${date}`)}`;
		if (!(await env.SUBMIT_LIMITER.limit({ key })).success) return json({ error: 'rate_limited' }, 429);
	}

	const tooLarge = () => json({ error: 'too_large' }, 413);
	if (Number(request.headers.get('content-length')) > MAX_BYTES) return tooLarge();
	const reader = request.body?.getReader();
	const bytes = new Uint8Array(MAX_BYTES);
	let size = 0;
	if (reader) {
		for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
			if (size + chunk.value.byteLength > MAX_BYTES) {
				await reader.cancel();
				return tooLarge();
			}
			bytes.set(chunk.value, size);
			size += chunk.value.byteLength;
		}
	}
	let raw: unknown;
	try {
		raw = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, size)));
	} catch {
		return json({ error: 'invalid_json' }, 400);
	}
	const field = invalidEnvelope(raw);
	if (field !== undefined) return invalid(field);
	const body = raw as Envelope;
	const failedVerification = await verify(env, site, body.turnstileToken, ip);
	if (failedVerification) return failedVerification;

	const { requestId, formRevision, category, rating, context, system } = body;
	const message = body.message?.trim() || null;
	const contact = body.contact?.trim() ?? null;
	const page = body.pageUrl === undefined ? null : URL.parse(body.pageUrl);
	const pagePath = page ? page.origin + page.pathname : null;
	const pageUrl = (mode: SiteConfig['pageUrl']) => mode === 'path' ? pagePath : body.pageUrl ?? null;
	const ratingValue = rating?.kind === 'thumbs'
		? rating.value === 'up' ? 1 : rating.value === 'down' ? -1 : null
		: typeof rating?.value === 'number' ? rating.value : null;
	const contextValid = !context || (Object.keys(context).length <= 10 && Object.entries(context).every(([key, value]) =>
		/^[a-zA-Z0-9_-]{1,32}$/.test(key) && typeof value === 'string' && value.length <= 200,
	));
	const systemValid = !system || validSystem(system);
	const normalized = {
		formRevision, category, message, ratingKind: rating?.kind ?? null, ratingValue, contact,
		context: contextValid ? context : false, system: systemValid ? system : false,
	};
	// Keep the URL mode in the hash so a replay still uses the original revision's URL rules.
	const fingerprint = (mode: SiteConfig['pageUrl']) => sha256(stableJson({
		...normalized, pageUrl: body.pageUrl === undefined ? null : { mode, value: pageUrl(mode) ?? body.pageUrl },
	}));
	const hash = await fingerprint(site.pageUrl);
	const existing = () => env.DB.prepare('SELECT id, content_hash FROM submissions WHERE site_id=? AND request_id=?')
		.bind(site.id, requestId).first<{ id: string; content_hash: string }>();
	async function replay(row: { id: string; content_hash: string }): Promise<Response> {
		if (row.content_hash === hash) return json({ id: row.id }, 200);
		if (formRevision !== site.revision && body.pageUrl !== undefined) {
			for (const mode of ['path', 'full'] as const) {
				if (mode !== site.pageUrl && row.content_hash === await fingerprint(mode)) return json({ id: row.id }, 200);
			}
		}
		return json({ error: 'request_id_conflict' }, 409);
	}
	const prior = await existing();
	if (prior) return replay(prior);
	if (formRevision !== site.revision) return json({ error: 'form_changed' }, 409);

	const config = site.categories.find(item => item.id === category);
	if (!config) return invalid('category');
	if (message && [...message].length > 2000) return invalid('message');
	if (rating && (!site.rating?.categories.includes(category) || rating.kind !== site.rating.kind || ratingValue === null ||
		(rating.kind === 'stars' && (!Number.isInteger(ratingValue) || ratingValue < 1 || ratingValue > 5)))) return invalid('rating');
	if (config.requiresText && message === null) return json({ error: 'message_required' }, 400);
	if (message === null && rating === undefined) return json({ error: 'empty' }, 400);
	if (contact !== null && (!site.contact || contact.length > 254 || !/^[^@]+@[^@]+$/.test(contact))) return invalid('contact');
	if (body.pageUrl !== undefined && (site.pageUrl === 'off' || page?.origin !== origin ||
		(site.pageUrl === 'full' && body.pageUrl.length > 2048))) return invalid('pageUrl');
	if (!contextValid) return invalid('context');
	if (system && (!site.systemInfo?.categories.includes(category) || !systemValid)) return invalid('system');

	const id = crypto.randomUUID();
	const now = Date.now();
	const targets = site.targets.filter(target => !target.categories || target.categories.includes(category));
	const deliveryIds = targets.map(() => crypto.randomUUID());
	try {
		await env.DB.batch([
			env.DB.prepare(
				`INSERT INTO submissions (id, site_id, request_id, content_hash, form_revision, created_at, expires_at,
				 category, rating_kind, rating, message, contact, page_url, context, system)
				 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			).bind(id, site.id, requestId, hash, formRevision, now, now + site.retentionDays * 86_400_000, category,
				normalized.ratingKind, ratingValue, message, contact, pageUrl(site.pageUrl), context ? stableJson(context) : null, system ? stableJson(system) : null),
			...targets.map((target, index) => env.DB.prepare(
				'INSERT INTO deliveries (id, submission_id, site_id, target_id, due_at) VALUES (?,?,?,?,?)',
			).bind(deliveryIds[index], id, site.id, target.id, now)),
		]);
	} catch (error) {
		if (error instanceof Error && error.message.includes('UNIQUE constraint failed: submissions.site_id, submissions.request_id')) {
			const duplicate = await existing();
			if (duplicate) return replay(duplicate);
		}
		throw error;
	}
	ctx.waitUntil(deliverNow(env, deliveryIds));
	return json({ id }, 201);
}
