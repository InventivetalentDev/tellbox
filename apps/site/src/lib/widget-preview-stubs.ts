// Replaces the network, Turnstile, the modal and focus in the widget preview frame. widget-preview.ts imports
// this module first, so the replacements exist before the widget's code runs.
import type { PublicForm, Turnstile } from '@tellbox/core';

// The categories, rating and fields of the example site in apps/worker/wrangler.jsonc. The site build doesn't
// type-check, so check this against `PublicForm` in packages/core/src/core.ts when that type changes.
const form: PublicForm = {
	siteId: 'preview',
	revision: 1,
	categories: [
		{ id: 'bug', requiresText: true },
		{ id: 'feature', requiresText: true },
		{ id: 'general', requiresText: false },
	],
	defaultCategory: 'general',
	rating: { kind: 'thumbs', categories: ['general'] },
	contact: true,
	pageUrl: 'off',
	systemInfo: { categories: ['bug'] },
	turnstileSiteKey: 'preview',
};

window.fetch = async input => {
	const url = input instanceof Request ? input.url : String(input);
	if (url.endsWith('/v1/sites/preview/form')) return Response.json(form);
	throw new TypeError('The widget preview sends nothing');
};

// Never calls back with a token, so the preview can't send.
const turnstile: Turnstile = { render: () => 'preview', reset() {}, remove() {} };
window.turnstile = turnstile;

// The preview is visual only. A modal dialog and the widget's focus calls would move the home page's focus
// into the frame, so here the dialog opens without focusing anything, and focus calls do nothing.
HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
HTMLElement.prototype.focus = () => {};
