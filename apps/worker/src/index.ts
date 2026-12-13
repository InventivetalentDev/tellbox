import { handleAdmin } from './admin.ts';
import { purge, sweep } from './delivery.ts';
import { handleMcp } from './mcp.ts';
import { getSites, publicForm } from './sites.ts';
import { cors, json, preflight, submit } from './submissions.ts';

export default {
	async fetch(request: Request, env: WorkerEnv, ctx): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return handleAdmin(request, env, url);
		if (url.pathname === '/mcp') return handleMcp(request, env, ctx);
		const match = /^\/v1\/sites\/([a-z0-9-]{1,64})\/(form|submissions)$/.exec(url.pathname);
		if (!match) return new Response('Not found', { status: 404 });

		const [, siteId, route] = match;
		const isForm = route === 'form';
		let origin: string | undefined;
		try {
			const site = getSites(env).get(siteId);
			if (!site) return cors(json({ error: 'site_not_found' }, 404), origin, isForm);

			origin = site.allowedOrigins.find(origin => origin === request.headers.get('Origin'));
			let response: Response;
			if (request.method === 'OPTIONS') {
				response = preflight(origin);
			} else if (isForm && request.method === 'GET') {
				response = Response.json(publicForm(site), { headers: { 'cache-control': 'public, max-age=60' } });
			} else if (route === 'submissions' && request.method === 'POST') {
				response = await submit(request, env, ctx, site, origin);
			} else {
				response = methodNotAllowed(isForm ? 'GET' : 'POST');
			}
			return cors(response, origin, isForm);
		} catch (error) {
			console.error(JSON.stringify({
				message: 'Request failed', path: `/v1/sites/:siteId/${route}`, siteId,
				error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
			}));
			return cors(json({ error: 'internal' }, 500), origin, isForm);
		}
	},

	scheduled(_event, env: WorkerEnv, ctx): void {
		ctx.waitUntil((async () => {
			await sweep(env, Date.now());
			await purge(env, Date.now());
		})());
	},
} satisfies ExportedHandler<Env>;

function methodNotAllowed(allowed: string): Response {
	return new Response('Method not allowed', { status: 405, headers: { allow: allowed } });
}
