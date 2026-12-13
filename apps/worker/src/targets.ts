import { readSecret, type SiteConfig, type TargetConfig } from './sites.ts';
import type { StoredSubmission } from './delivery.ts';

export type SendResult = { kind: 'ok' } | { kind: 'retry'; code: string; retryAfterMs?: number } | { kind: 'fail'; code: string };

export function viewerLink(env: WorkerEnv, id: string): string | undefined {
	// Discord rejects embeds with a URL that isn't absolute.
	const admin = URL.parse(env.ADMIN_URL);
	return admin?.protocol === 'https:' || admin?.protocol === 'http:'
		? `${admin.href.replace(/\/$/, '')}/submissions/${id}` : undefined;
}

export async function send(env: WorkerEnv, site: SiteConfig, target: TargetConfig, sub: StoredSubmission, deliveryId: string): Promise<SendResult> {
	const url = readSecret(env, target.urlSecret);
	if (!url) return { kind: 'fail', code: 'missing_secret' };

	const full = (target.payload ?? (target.type === 'webhook' ? 'summary' : 'full')) === 'full';
	const message = full ? sub.message : null;
	const page = full ? sub.page_url : null;
	const rating = sub.rating_kind && sub.rating !== null ? { kind: sub.rating_kind, value: sub.rating } : undefined;
	const ratingText = rating && (rating.kind === 'stars' ? `${rating.value}/5` : rating.value === 1 ? 'Up' : 'Down');
	const title = `${site.categories.find(category => category.id === sub.category)?.label?.en || sub.category} · ${site.id}`;
	const timestamp = new Date(sub.created_at).toISOString();
	const link = viewerLink(env, sub.id);
	const headers = new Headers({ 'content-type': 'application/json' });
	let body: string;

	switch (target.type) {
		case 'discord':
			body = JSON.stringify({
				allowed_mentions: { parse: [] },
				embeds: [{
					title: truncate(title, 256),
					url: link,
					description: message === null ? undefined : truncate(escapeDiscord(message), 4000),
					fields: [
						...(ratingText ? [{ name: 'Rating', value: truncate(ratingText, 1024) }] : []),
						...(page ? [{ name: 'Page', value: truncate(escapeDiscord(page), 1024) }] : []),
					],
					footer: { text: sub.id },
					timestamp,
				}],
			});
			break;
		case 'slack': {
			// Markup parsing is off for visitor text, so the viewer link is a plain URL rather than <url|text>.
			const text = [title, message, ratingText && `Rating: ${ratingText}`, page && `Page: ${page}`, sub.id, timestamp, link && `Viewer: ${link}`].filter(Boolean).join('\n');
			body = JSON.stringify({
				text: text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
				mrkdwn: false, unfurl_links: false, unfurl_media: false,
			});
			break;
		}
		case 'ntfy':
			headers.set('content-type', 'text/plain');
			headers.set('Title', `${sub.category} - ${site.id}`);
			headers.set('Tags', 'speech_balloon');
			headers.set('Markdown', 'no');
			if (link) headers.set('Click', link);
			if (target.tokenSecret !== undefined) {
				const token = readSecret(env, target.tokenSecret);
				if (!token) return { kind: 'fail', code: 'missing_secret' };
				headers.set('Authorization', `Bearer ${token}`);
			}
			body = truncate(full
				? [message, ratingText && `Rating: ${ratingText}`, page && `Page: ${page}`].filter(Boolean).join('\n')
				: [sub.category, ratingText].filter(Boolean).join(' · '), 500);
			break;
		case 'webhook': {
			const secret = readSecret(env, target.signingSecret);
			if (!secret) return { kind: 'fail', code: 'missing_secret' };
			body = JSON.stringify({
				deliveryId, siteId: site.id,
				submission: {
					id: sub.id, createdAt: sub.created_at, category: sub.category, rating,
					message: message ?? undefined, pageUrl: page ?? undefined, context: full && sub.context ? JSON.parse(sub.context) : undefined,
				},
			});
			const timestamp = Math.floor(Date.now() / 1000);
			const encoder = new TextEncoder();
			const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
			const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${deliveryId}.${body}`)));
			const signature = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
			headers.set('tellbox-delivery', deliveryId);
			headers.set('tellbox-signature', `t=${timestamp},v1=${signature}`);
			break;
		}
	}

	let response: Response;
	try {
		let requestUrl = url;
		if (target.type === 'discord') {
			// Discord can answer before saving the message unless we wait.
			const u = new URL(url);
			u.searchParams.set('wait', 'true');
			requestUrl = u.href;
		}
		response = await fetch(requestUrl, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(5000) });
	} catch (error) {
		const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
		return { kind: 'retry', code: timeout ? 'timeout' : 'network_error' };
	}
	let result: SendResult;
	const code = `http_${response.status}`;
	if (response.ok) {
		result = { kind: 'ok' };
	} else if (response.status === 408 || response.status === 429 || response.status >= 500) {
		const header = response.headers.get('Retry-After');
		const delay = header === null ? NaN : /^\d+$/.test(header) ? Number(header) * 1000 : Math.max(0, Date.parse(header) - Date.now());
		result = Number.isSafeInteger(delay) ? { kind: 'retry', code, retryAfterMs: delay } : { kind: 'retry', code };
	} else {
		result = { kind: 'fail', code };
	}
	// The status already determines the delivery result.
	await response.body?.cancel().catch(() => {});
	return result;
}

function escapeDiscord(text: string): string {
	return text.replace(/[\\*_~`|>#\[\]()<:-]/g, '\\$&');
}

function truncate(text: string, limit: number): string {
	const characters = [...text];
	return characters.length > limit ? characters.slice(0, limit - 1).join('') + '…' : text;
}
