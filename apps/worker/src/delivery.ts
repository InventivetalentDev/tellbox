import { getSites } from './sites.ts';
import { send } from './targets.ts';

export type StoredSubmission = {
	id: string;
	created_at: number;
	category: string;
	rating_kind: 'thumbs' | 'stars' | null;
	rating: number | null;
	message: string | null;
	page_url: string | null;
	context: string | null;
};

type Delivery = {
	id: string;
	submission_id: string;
	site_id: string;
	target_id: string;
	attempts: number;
	lease_id: string;
};

const BACKOFF = [60_000, 300_000, 1_800_000, 7_200_000];

export function claim(env: WorkerEnv, deliveryId: string, now: number): Promise<Delivery | null> {
	return env.DB.prepare(
		`UPDATE deliveries SET lease_id=?, lease_expires_at=?, attempts=attempts+1
		 WHERE id=? AND state='pending' AND due_at<=? AND (lease_expires_at IS NULL OR lease_expires_at<?)
		 RETURNING *`,
	).bind(crypto.randomUUID(), now + 120_000, deliveryId, now, now).first<Delivery>();
}

export async function attempt(env: WorkerEnv, row: Delivery): Promise<void> {
	const sub = await env.DB.prepare('SELECT * FROM submissions WHERE id=? AND expires_at>?')
		.bind(row.submission_id, Date.now()).first<StoredSubmission>();
	if (!sub) {
		await env.DB.prepare('DELETE FROM deliveries WHERE id=? AND lease_id=?').bind(row.id, row.lease_id).run();
		return;
	}
	const site = getSites(env).get(row.site_id);
	const target = site?.targets.find(target => target.id === row.target_id);
	const result = site && target ? await send(env, site, target, sub, row.id) : { kind: 'fail', code: 'target_removed' } as const;

	const now = Date.now();
	const where = 'WHERE id=? AND lease_id=?';
	const clearLease = 'lease_id=NULL, lease_expires_at=NULL';
	let update: D1PreparedStatement;
	if (result.kind === 'ok') {
		update = env.DB.prepare(`UPDATE deliveries SET state='sent', sent_at=?, ${clearLease} ${where}`).bind(now, row.id, row.lease_id);
	} else if (result.kind === 'fail' || row.attempts >= 5) {
		update = env.DB.prepare(`UPDATE deliveries SET state='failed', last_error=?, ${clearLease} ${where}`).bind(result.code, row.id, row.lease_id);
	} else {
		const backoff = BACKOFF[row.attempts - 1];
		const retryAfterMs = Math.min(result.retryAfterMs ?? 0, BACKOFF[BACKOFF.length - 1]);
		const dueAt = now + Math.max(backoff + Math.floor(Math.random() * backoff * 0.1), retryAfterMs);
		update = env.DB.prepare(`UPDATE deliveries SET due_at=?, last_error=?, ${clearLease} ${where}`).bind(dueAt, result.code, row.id, row.lease_id);
	}
	await update.run();
}

export async function deliverNow(env: WorkerEnv, ids: string[], now?: number): Promise<void> {
	for (let index = 0; index < ids.length; index += 2) {
		const results = await Promise.allSettled(ids.slice(index, index + 2).map(async id => {
			const row = await claim(env, id, now ?? Date.now());
			if (row) await attempt(env, row);
		}));
		for (const [offset, result] of results.entries()) {
			if (result.status === 'rejected') {
				const error: unknown = result.reason;
				console.error(JSON.stringify({
					message: 'Delivery failed', deliveryId: ids[index + offset],
					error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
				}));
			}
		}
	}
}

export async function sweep(env: WorkerEnv, now: number): Promise<void> {
	const { results } = await env.DB.prepare(
		`SELECT id, attempts, lease_id FROM deliveries
		 WHERE state='pending' AND due_at<=? AND (lease_expires_at IS NULL OR lease_expires_at<?)
		 ORDER BY due_at LIMIT 20`,
	).bind(now, now).all<Pick<Delivery, 'id' | 'attempts' | 'lease_id'>>();
	const ids: string[] = [];
	for (const row of results) {
		if (row.attempts >= 5) {
			await env.DB.prepare(
				`UPDATE deliveries SET state='failed', last_error='lease_expired', lease_id=NULL, lease_expires_at=NULL
				 WHERE id=? AND lease_id=? AND lease_expires_at<? AND state='pending'`,
			).bind(row.id, row.lease_id, now).run();
		} else {
			ids.push(row.id);
		}
	}
	await deliverNow(env, ids, now);
}

export async function purge(env: WorkerEnv, now: number): Promise<void> {
	await env.DB.prepare('DELETE FROM submissions WHERE id IN (SELECT id FROM submissions WHERE expires_at<? LIMIT 500)').bind(now).run();
}
