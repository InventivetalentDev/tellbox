/** In the static build, Workers static assets set the content type from the file extension; these headers cover `astro dev`. */
export function markdownResponse(text: string): Response {
	return new Response(text, { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
}

export function textResponse(text: string): Response {
	return new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
