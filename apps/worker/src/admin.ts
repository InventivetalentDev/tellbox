import { verifyAccess } from './access.ts';
import type { StoredSubmission } from './delivery.ts';
import { getSites, isObject } from './sites.ts';
import { UUID } from './submissions.ts';

type Submission = StoredSubmission & {
	site_id: string;
	status: 'new' | 'done';
	expires_at: number;
	form_revision: number;
	request_id: string;
	contact: string | null;
	system: string | null;
};

type ListRow = Pick<Submission, 'id' | 'created_at' | 'site_id' | 'category' | 'rating_kind' | 'rating' | 'message' | 'status'> & {
	sent: number;
	failed: number;
	pending: number;
};

type DeliveryRow = {
	target_id: string;
	state: string;
	attempts: number;
	last_error: string | null;
	sent_at: number | null;
	due_at: number;
};

const PAGE_SIZE = 50;
const adminHeaders = {
	'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
	'cache-control': 'no-store',
	'referrer-policy': 'same-origin',
	'x-content-type-options': 'nosniff',
};

export async function handleAdmin(request: Request, env: WorkerEnv, url: URL): Promise<Response> {
	const path = url.pathname;
	try {
		if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return textResponse('Not found', 404);
		const identity = await verifyAccess(request, env);
		// Service tokens (used by agents on /mcp) carry common_name instead of email. The viewer shows
		// visitors' contact addresses, so only people who signed in with an email may open it.
		if (!identity || typeof identity.email !== 'string' || !identity.email) return textResponse('Forbidden', 403);
		if (request.method === 'POST' && request.headers.get('Origin') !== url.origin) return textResponse('Forbidden', 403);

		const match = /^\/admin\/submissions\/([^/]+)(?:\/(status|delete))?$/.exec(path);
		if (path !== '/admin' && (!match || !UUID.test(match[1]))) return errorPage('Not found', 404);

		const action = match?.[2];
		const method = action ? 'POST' : 'GET';
		if (request.method !== method) return errorPage('Method not allowed', 405, { allow: method });
		if (!match) return await list(env, url.searchParams);
		const id = match[1];
		if (!action) return await detail(env, id);

		const location = action === 'status' ? detailPath(id) : '/admin';
		let statement: D1PreparedStatement;
		if (action === 'status') {
			const form = await request.formData().catch(() => null);
			const status = form?.get('status');
			if (status !== 'new' && status !== 'done') return errorPage('Invalid status', 400);
			statement = env.DB.prepare('UPDATE submissions SET status=? WHERE id=?').bind(status, id);
		} else {
			statement = env.DB.prepare('DELETE FROM submissions WHERE id=?').bind(id);
		}
		const { meta } = await statement.run();
		if (!meta.changes) return errorPage('Not found', 404);
		return htmlResponse('', 303, { location });
	} catch (error) {
		console.error(JSON.stringify({
			message: 'Admin request failed', path,
			error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
		}));
		return errorPage('Internal server error', 500);
	}
}

async function list(env: WorkerEnv, query: URLSearchParams): Promise<Response> {
	const sites = getSites(env);
	const categories = [...new Set([...sites.values()].flatMap(site => site.categories.map(category => category.id)))];
	const site = query.get('site') ?? '';
	const category = query.get('category') ?? '';
	const status = query.get('status');
	const filters = {
		site: sites.has(site) ? site : '',
		category: categories.includes(category) ? category : '',
		status: status === 'done' || status === 'all' ? status : 'new',
	};
	const rawPage = query.get('page') ?? '';
	const requestedPage = Number(rawPage);
	const currentPage = !/\D/.test(rawPage) && Number.isSafeInteger(requestedPage) && requestedPage >= 1 ? requestedPage : 1;

	const conditions: string[] = [];
	const bindings: string[] = [];
	for (const [column, value] of [['site_id', filters.site], ['category', filters.category], ['status', filters.status === 'all' ? '' : filters.status]]) {
		if (!value) continue;
		conditions.push(`${column}=?`);
		bindings.push(value);
	}

	const { results } = await env.DB.prepare(
		`WITH selected AS (
			SELECT id, created_at, site_id, category, rating_kind, rating, message, status
			FROM submissions ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
			ORDER BY created_at DESC, id DESC LIMIT ${PAGE_SIZE + 1} OFFSET ?
		)
		SELECT s.*, COUNT(CASE WHEN d.state='sent' THEN 1 END) AS sent,
			COUNT(CASE WHEN d.state='failed' THEN 1 END) AS failed,
			COUNT(CASE WHEN d.state='pending' THEN 1 END) AS pending
		FROM selected s LEFT JOIN deliveries d ON d.submission_id=s.id
		GROUP BY s.id ORDER BY s.created_at DESC, s.id DESC`,
	).bind(...bindings, (currentPage - 1) * PAGE_SIZE).all<ListRow>();

	const rows = results.slice(0, PAGE_SIZE).map(listRow).join('');
	const table = rows ? `<div class="table-scroll" role="region" aria-label="Submissions" tabindex="0">
		<table>
			<thead><tr><th>Created (UTC)</th><th>Site</th><th>Category</th><th>Rating</th><th>Message</th><th>Status</th><th>Deliveries</th></tr></thead>
			<tbody>${rows}</tbody>
		</table>
	</div>` : '<p>No submissions match these filters.</p>';
	const pageLink = (number: number, label: string) => {
		const params = new URLSearchParams(filters);
		params.set('page', String(number));
		return `<a href="/admin?${escapeHtml(params.toString())}">${escapeHtml(label)}</a>`;
	};
	const links = [
		currentPage > 1 ? pageLink(currentPage - 1, 'Newer') : '',
		results.length > PAGE_SIZE ? pageLink(currentPage + 1, 'Older') : '',
	].join('');
	return htmlResponse(page('Submissions', `
		<form class="filters" action="/admin" method="get">
			<label>Site <select name="site">${options(['', ...sites.keys()], filters.site, 'All sites')}</select></label>
			<label>Category <select name="category">${options(['', ...categories], filters.category, 'All categories')}</select></label>
			<label>Status <select name="status">${options(['new', 'done', 'all'], filters.status)}</select></label>
			<button>Filter</button>
		</form>
		${table}
		${links ? `<nav aria-label="Pagination">${links}</nav>` : ''}
	`));
}

function listRow(row: ListRow): string {
	const message = [...(row.message ?? '')].slice(0, 140).join('').replace(/\s+/g, ' ');
	const deliveries = [
		row.sent && `${row.sent} sent`,
		row.failed && `${row.failed} failed`,
		row.pending && `${row.pending} pending`,
	].filter(Boolean).join(', ');
	return `<tr>
		<td class="date"><a href="${escapeHtml(detailPath(row.id))}">${escapeHtml(utc(row.created_at))}</a></td>
		<td>${escapeHtml(row.site_id)}</td><td>${escapeHtml(row.category)}</td><td>${escapeHtml(rating(row))}</td>
		<td>${escapeHtml(message)}</td><td>${escapeHtml(row.status)}</td><td>${escapeHtml(deliveries)}</td>
	</tr>`;
}

async function detail(env: WorkerEnv, id: string): Promise<Response> {
	const row = await env.DB.prepare('SELECT * FROM submissions WHERE id=?').bind(id).first<Submission>();
	if (!row) return errorPage('Not found', 404);

	const { results } = await env.DB.prepare(
		'SELECT target_id, state, attempts, last_error, sent_at, due_at FROM deliveries WHERE submission_id=? ORDER BY target_id',
	).bind(id).all<DeliveryRow>();
	const deliveries = results.map(delivery => `<tr>
		<td>${escapeHtml(delivery.target_id)}</td><td>${escapeHtml(delivery.state)}</td><td>${escapeHtml(delivery.attempts)}</td>
		<td>${escapeHtml(delivery.last_error ?? '')}</td><td class="date">${escapeHtml(utc(delivery.sent_at))}</td>
		<td class="date">${escapeHtml(utc(delivery.due_at))}</td>
	</tr>`).join('');

	const path = escapeHtml(detailPath(id));
	const done = row.status === 'done';
	const pageUrl = row.page_url ? URL.parse(row.page_url) : null;
	const pageText = escapeHtml(row.page_url ?? '');
	const pageLink = pageUrl && (pageUrl.protocol === 'http:' || pageUrl.protocol === 'https:')
		? `<a href="${escapeHtml(pageUrl.href)}" rel="noreferrer">${pageText}</a>` : pageText;
	const contact = row.contact
		? `<a href="mailto:${escapeHtml(encodeURIComponent(row.contact).replace('%40', '@'))}">${escapeHtml(row.contact)}</a>` : '';

	return htmlResponse(page('Submission', `
		<p><a href="/admin">Back to submissions</a></p>
		<dl>
			<dt>Site</dt><dd>${escapeHtml(row.site_id)}</dd>
			<dt>Category</dt><dd>${escapeHtml(row.category)}</dd>
			<dt>Status</dt><dd>${escapeHtml(row.status)}</dd>
			<dt>Created (UTC)</dt><dd>${escapeHtml(utc(row.created_at))}</dd>
			<dt>Expires (UTC)</dt><dd>${escapeHtml(utc(row.expires_at))}</dd>
			<dt>Form revision</dt><dd>${escapeHtml(row.form_revision)}</dd>
			<dt>Request ID</dt><dd>${escapeHtml(row.request_id)}</dd>
			<dt>Rating</dt><dd>${escapeHtml(rating(row))}</dd>
			<dt>Contact</dt><dd>${contact}</dd>
			<dt>Page URL</dt><dd>${pageLink}</dd>
		</dl>
		<h2>Message</h2>
		<p class="message">${escapeHtml(row.message ?? '')}</p>
		${keyValueTable('Context', row.context)}
		${keyValueTable('System', row.system)}
		<h2>Deliveries</h2>
		${deliveries ? `<div class="table-scroll" role="region" aria-label="Deliveries" tabindex="0">
			<table>
				<thead><tr><th>Target ID</th><th>State</th><th>Attempts</th><th>Last error</th><th>Sent (UTC)</th><th>Next due (UTC)</th></tr></thead>
				<tbody>${deliveries}</tbody>
			</table>
		</div>` : '<p>No deliveries.</p>'}
		<div class="actions">
			<form action="${path}/status" method="post">
				<button name="status" value="${escapeHtml(done ? 'new' : 'done')}">${escapeHtml(done ? 'Reopen' : 'Mark done')}</button>
			</form>
			<details>
				<summary>Delete…</summary>
				<form action="${path}/delete" method="post"><button>Delete permanently</button></form>
			</details>
		</div>
	`));
}

function keyValueTable(title: string, json: string | null): string {
	if (!json) return '';
	const data: unknown = JSON.parse(json);
	if (!isObject(data)) return '';
	const rows = Object.entries(data).map(([key, value]) => {
		const display = (key === 'viewport' || key === 'screen') && isObject(value)
			? `${value.width}×${value.height}`
			: typeof value === 'string' ? value : JSON.stringify(value);
		return `<tr><th scope="row">${escapeHtml(key)}</th><td>${escapeHtml(display)}</td></tr>`;
	}).join('');
	return `<h2>${escapeHtml(title)}</h2><table><tbody>${rows}</tbody></table>`;
}

function options(values: string[], selected: string, emptyLabel = ''): string {
	return values.map(value =>
		`<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(value || emptyLabel)}</option>`,
	).join('');
}

function detailPath(id: string): string {
	return `/admin/submissions/${encodeURIComponent(id)}`;
}

function utc(ms: number | null): string {
	return ms === null ? '' : new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

function rating(row: Pick<Submission, 'rating' | 'rating_kind'>): string {
	if (row.rating === null || row.rating_kind === null) return '';
	if (row.rating_kind === 'stars') return `${row.rating}/5`;
	return row.rating === 1 ? '👍' : '👎';
}

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value: string | number): string {
	return String(value).replace(/[&<>"']/g, char => entities[char]);
}

function page(title: string, body: string): string {
	const heading = escapeHtml(title);
	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title>${heading}</title>
	<style>
		:root { color-scheme: light dark; font-family: system-ui, sans-serif; line-height: 1.5; }
		body { max-width: 74rem; margin: auto; padding: 1rem; overflow-wrap: anywhere; }
		h1, h2 { line-height: 1.2; }
		.filters { display: flex; flex-wrap: wrap; align-items: end; gap: .75rem; }
		label { display: grid; gap: .25rem; }
		button, select { font: inherit; padding: .25rem .5rem; }
		.table-scroll { overflow-x: auto; margin-block: 1rem; }
		table { border-collapse: collapse; width: 100%; }
		td, th { text-align: left; vertical-align: top; padding: .5rem; border-bottom: 1px solid GrayText; }
		td.date { white-space: nowrap; }
		nav { display: flex; gap: 1rem; }
		dl { display: grid; grid-template-columns: minmax(6rem, max-content) 1fr; gap: .25rem .75rem; }
		dt { font-weight: 600; }
		dd { margin: 0; }
		.message { white-space: pre-wrap; }
		.actions { margin-block: 1.5rem; display: grid; gap: .75rem; }
		summary { cursor: pointer; }
		details form { margin-top: .5rem; }
	</style>
</head>
<body><main><h1>${heading}</h1>${body}</main></body>
</html>`;
}

function htmlResponse(body: string, status = 200, headers?: Record<string, string>): Response {
	return new Response(body, {
		status, headers: { ...adminHeaders, 'content-type': 'text/html; charset=utf-8', ...headers },
	});
}

function textResponse(body: string, status: number): Response {
	return new Response(body, {
		status, headers: { ...adminHeaders, 'content-type': 'text/plain; charset=utf-8' },
	});
}

function errorPage(title: string, status: number, headers?: Record<string, string>): Response {
	return htmlResponse(page(title, '<p><a href="/admin">Back to submissions</a></p>'), status, headers);
}
