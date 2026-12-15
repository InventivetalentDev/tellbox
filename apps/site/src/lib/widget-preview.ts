// Runs inside the widget preview frame on the home page. It shows the real widget, open, built from this
// repository's source. widget-preview-stubs.ts replaces the network and Turnstile, so the preview never
// contacts the demo Worker or Cloudflare; the page's Content Security Policy also blocks both.
// The home page writes the theme into `#tellbox-theme`.
import './widget-preview-stubs';
import type { TellboxWidget } from '../../../../packages/widget/src/widget.ts';
import '../../../../packages/widget/src/widget.ts';

const widget = document.createElement('tellbox-widget') as TellboxWidget;
widget.setAttribute('site', 'preview');
widget.setAttribute('endpoint', location.origin);
widget.setAttribute('lang', 'en');
widget.setAttribute('privacy-url', '/privacy/');
document.body.append(widget);

// Size the frame to the dialog's content, so it shows all of it, Send button included. The content changes
// when the form renders and when a theme changes the font or spacing. The frame is same-origin, so the
// preview sets its height directly; the home page needs no script of its own for this.
const frame = window.frameElement as HTMLElement | null;
const dialog = widget.shadowRoot!.querySelector('dialog')!;
const fit = () => {
	// The page puts .75rem above the dialog; leave the same below it, plus the frame's border.
	if (frame) frame.style.height = `calc(${Math.ceil(dialog.scrollHeight)}px + 1.5rem + 2px)`;
};
const observer = new ResizeObserver(fit);
new MutationObserver(() => {
	observer.disconnect();
	for (const child of dialog.querySelectorAll('*')) observer.observe(child);
	fit();
}).observe(dialog, { childList: true, subtree: true });

void widget.open({ category: 'general' });
fit();
