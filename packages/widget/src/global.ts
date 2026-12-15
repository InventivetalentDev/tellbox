import './widget.ts';
import type { TellboxWidget } from './widget.ts';
import type { Strings } from '@tellbox/core';

type InitOptions = {
	site: string;
	endpoint: string;
	lang?: string;
	theme?: 'light' | 'dark' | 'auto';
	privacyUrl?: string;
	/** Set to `false` to hide the "Powered by tellbox" link. */
	branding?: boolean;
	translations?: Partial<Strings>;
	context?: TellboxWidget['context'];
};

declare global {
	interface Window {
		Tellbox: {
			init(options: InitOptions): TellboxWidget;
			open(options?: Parameters<TellboxWidget['open']>[0]): Promise<void>;
		};
	}
}

let widget: TellboxWidget | undefined;
window.Tellbox = {
	init(options) {
		if (widget) return widget;
		widget = document.createElement('tellbox-widget') as TellboxWidget;
		for (const [name, value] of Object.entries({
			site: options.site, endpoint: options.endpoint, lang: options.lang, theme: options.theme, 'privacy-url': options.privacyUrl,
			branding: options.branding === false ? 'off' : undefined,
		})) {
			if (value !== undefined) widget.setAttribute(name, value);
		}
		widget.translations = options.translations;
		widget.context = options.context;
		document.body.append(widget);
		return widget;
	},
	open(options) {
		if (!widget) throw new Error('Tellbox.init() has not run');
		return widget.open(options);
	},
};

const script = document.currentScript as HTMLScriptElement | null;
if (script?.dataset.site !== undefined) {
	const { site, endpoint, lang, theme, privacyUrl, branding } = script.dataset;
	const init = () => window.Tellbox.init({
		site, endpoint: endpoint ?? new URL(script.src).origin, lang, theme: theme as InitOptions['theme'], privacyUrl,
		branding: branding !== 'off',
	});
	if (document.body) init();
	else document.addEventListener('DOMContentLoaded', init, { once: true });
}
