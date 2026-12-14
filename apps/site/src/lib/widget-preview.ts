// Runs inside the widget preview frame on the home page. It shows the real widget, open, built from this
// repository's source. A fixed form and a stand-in for Turnstile replace the network, so the preview never
// contacts the demo Worker or Cloudflare. The home page writes the theme into `#tellbox-theme`.
import type { PublicForm, Turnstile } from '@tellbox/core';
import type { TellboxWidget } from '../../../../packages/widget/src/widget.ts';
import '../../../../packages/widget/src/widget.ts';

// The categories, rating and fields of the example site in apps/worker/wrangler.jsonc.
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

const widget = document.createElement('tellbox-widget') as TellboxWidget;
widget.setAttribute('site', 'preview');
widget.setAttribute('endpoint', location.origin);
widget.setAttribute('lang', 'en');
widget.setAttribute('privacy-url', '/privacy/');
document.body.append(widget);
void widget.open({ category: 'general' });

// Tell the home page how tall the dialog's content is, so the frame shows all of it, Send button included.
// It changes when the form renders and when a theme changes the font or spacing.
const dialog = widget.shadowRoot!.querySelector('dialog')!;
const reportHeight = () => parent.postMessage({ tellboxPreviewHeight: dialog.scrollHeight }, location.origin);
const observer = new ResizeObserver(reportHeight);
new MutationObserver(() => {
	observer.disconnect();
	for (const child of dialog.querySelectorAll('*')) observer.observe(child);
	reportHeight();
}).observe(dialog, { childList: true, subtree: true });
