import { createMcpHandler, McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { verifyAccess } from './access.ts';
import type { StoredSubmission } from './delivery.ts';
import { getSites } from './sites.ts';
import { UUID } from './submissions.ts';
import { viewerLink } from './targets.ts';

type SummaryRow = Omit<StoredSubmission, 'context'> & {
	site_id: string;
	status: 'new' | 'done';
};

type ListRow = SummaryRow & { sent: number; failed: number; pending: number };
type DetailRow = SummaryRow & {
	expires_at: number;
	form_revision: number;
	context: string | null;
	system: string | null;
};

type DeliveryRow = {
	target_id: string;
	state: 'sent' | 'failed' | 'pending';
	attempts: number;
	last_error: string | null;
	sent_at: number | null;
	due_at: number;
};

const listInput = z.object({
	site: z.string().optional().describe('Configured site ID.'),
	category: z.string().optional(),
	status: z.enum(['new', 'done', 'all']).default('new'),
	since: z.string().optional().describe('Include submissions created at or after this ISO 8601 date or datetime. Values without a UTC offset are read as UTC.'),
	limit: z.int().min(1).max(100).default(20),
	offset: z.int().min(0).default(0),
});
const sinceFormat = z.union([z.iso.date(), z.iso.datetime({ offset: true, local: true })]);
const submissionId = z.string().regex(UUID);

const handler = createMcpHandler(() => {
	const server = new McpServer({ name: 'tellbox', version: '0.1.0' });
	server.registerTool('list_feedback', {
		description: 'List feedback newest first with optional filters, delivery counts, and messages capped at 500 characters. Use nextOffset to fetch the next page. After changing statuses, list again from offset 0.',
		inputSchema: listInput,
	}, input => listFeedback(env, input));
	server.registerTool('get_feedback', {
		description: 'Get one submission by ID, including the full message, context, system information, and deliveries.',
		inputSchema: z.object({ id: submissionId }),
	}, ({ id }) => getFeedback(env, id));
	server.registerTool('set_feedback_status', {
		description: 'Mark a submission done or reopen it with status new. Returns the submission ID and updated status.',
		inputSchema: z.object({ id: submissionId, status: z.enum(['new', 'done']) }),
	}, async ({ id, status }) => {
		const { meta } = await env.DB.prepare('UPDATE submissions SET status=? WHERE id=?').bind(status, id).run();
		return meta.changes ? jsonResult({ id, status }) : toolError('Submission not found');
	});
	return server;
});

export async function handleMcp(request: Request, env: WorkerEnv, _ctx: ExecutionContext): Promise<Response> {
	if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return new Response('Not found', { status: 404 });
	if (!await verifyAccess(request, env)) return new Response('Forbidden', { status: 403 });
	// Agents send no Origin. A browser page on another site could otherwise reach /mcp with the owner's Access cookie.
	const origin = request.headers.get('Origin');
	if (origin !== null && origin !== new URL(request.url).origin) return new Response('Forbidden', { status: 403 });
	return handler.fetch(request);
}

async function listFeedback(env: WorkerEnv, { site, category, status, since, limit, offset }: z.infer<typeof listInput>): Promise<CallToolResult> {
	if (site !== undefined && !getSites(env).has(site)) return toolError('Invalid site');
	const sinceMs = since === undefined ? undefined : Date.parse(since);
	if (since !== undefined && (!sinceFormat.safeParse(since).success || !Number.isFinite(sinceMs))) {
		return toolError('Invalid since');
	}

	const conditions: string[] = [];
	const bindings: (string | number)[] = [];
	for (const [condition, value] of [
		['site_id=?', site],
		['category=?', category],
		['status=?', status === 'all' ? undefined : status],
		['created_at>=?', sinceMs],
	] as const) {
		if (value === undefined) continue;
		conditions.push(condition);
		bindings.push(value);
	}

	const { results } = await env.DB.prepare(
		`WITH selected AS (
			SELECT id, site_id, category, status, created_at, rating_kind, rating, message, page_url
			FROM submissions ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
			ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
		)
		SELECT s.*, COUNT(CASE WHEN d.state='sent' THEN 1 END) AS sent,
			COUNT(CASE WHEN d.state='failed' THEN 1 END) AS failed,
			COUNT(CASE WHEN d.state='pending' THEN 1 END) AS pending
		FROM selected s LEFT JOIN deliveries d ON d.submission_id=s.id
		GROUP BY s.id ORDER BY s.created_at DESC, s.id DESC`,
	).bind(...bindings, limit + 1, offset).all<ListRow>();

	return jsonResult({
		items: results.slice(0, limit).map(row => {
			const message = row.message === null ? null : [...row.message];
			return {
				...summary(row),
				message: message?.slice(0, 500).join('') ?? null,
				messageTruncated: message !== null && message.length > 500,
				deliveries: { sent: row.sent, failed: row.failed, pending: row.pending },
			};
		}),
		nextOffset: results.length > limit ? offset + limit : null,
	});
}

async function getFeedback(env: WorkerEnv, id: string): Promise<CallToolResult> {
	const row = await env.DB.prepare(
		`SELECT id, site_id, category, status, created_at, expires_at, form_revision,
			rating_kind, rating, message, page_url, context, system FROM submissions WHERE id=?`,
	).bind(id).first<DetailRow>();
	if (!row) return toolError('Submission not found');

	const { results } = await env.DB.prepare(
		'SELECT target_id, state, attempts, last_error, sent_at, due_at FROM deliveries WHERE submission_id=? ORDER BY target_id',
	).bind(id).all<DeliveryRow>();

	return jsonResult({
		...summary(row),
		expiresAt: new Date(row.expires_at).toISOString(),
		formRevision: row.form_revision,
		message: row.message,
		context: row.context === null ? null : JSON.parse(row.context),
		system: row.system === null ? null : JSON.parse(row.system),
		deliveries: results.map(delivery => ({
			target: delivery.target_id,
			state: delivery.state,
			attempts: delivery.attempts,
			lastError: delivery.last_error,
			sentAt: delivery.sent_at === null ? null : new Date(delivery.sent_at).toISOString(),
			nextDueAt: delivery.state === 'pending' ? new Date(delivery.due_at).toISOString() : null,
		})),
		viewerUrl: viewerLink(env, id) ?? null,
	});
}

function summary(row: SummaryRow) {
	const { id, site_id, category, status, created_at, rating_kind, rating, page_url } = row;
	return {
		id,
		site: site_id,
		category,
		status,
		createdAt: new Date(created_at).toISOString(),
		rating: rating_kind === null || rating === null ? null : {
			kind: rating_kind,
			value: rating_kind === 'stars' ? rating : rating === 1 ? 'up' : 'down',
		},
		pageUrl: page_url,
	};
}

function jsonResult(result: object): CallToolResult {
	return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}

function toolError(text: string): CallToolResult {
	return { isError: true, content: [{ type: 'text', text }] };
}
