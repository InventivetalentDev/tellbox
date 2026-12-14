// Live theme controls for the drop-in widget on the demo page.
// Markup contract, all inside `root`:
// - `[data-open="<category>"]` buttons open the widget on that category.
// - `[data-preset="<name>"]` buttons apply a preset; the active one gets `aria-pressed="true"`.
// - `input[data-accent]` (type color) and `input[data-radius]` (type range, px) adjust the current preset.
// - `[data-css]` shows the CSS a site would add for the current look.
// - `iframe[data-preview]`, optional, shows /widget-preview/ and gets the same CSS in its `#tellbox-theme`.
//   The frame grows to the height of the dialog's content, which the preview page reports.
export type Theme = Record<string, string>;

export const presets: Record<string, { label: string; theme: Theme }> = {
	default: { label: 'Default', theme: {} },
	midnight: {
		label: 'Midnight',
		theme: {
			'--tellbox-bg': '#0f172a', '--tellbox-fg': '#e2e8f0', '--tellbox-muted': '#94a3b8',
			'--tellbox-field-bg': '#1e293b', '--tellbox-border': '#64748b',
			'--tellbox-accent': '#f59e0b', '--tellbox-accent-fg': '#111827',
			'--tellbox-radius': '16px', '--tellbox-control-radius': '10px',
		},
	},
	paper: {
		label: 'Paper',
		theme: {
			'--tellbox-bg': '#fffdf7', '--tellbox-fg': '#1c1917', '--tellbox-muted': '#57534e',
			'--tellbox-field-bg': '#ffffff', '--tellbox-border': '#a8a29e',
			'--tellbox-accent': '#b91c1c', '--tellbox-accent-fg': '#ffffff',
			'--tellbox-radius': '2px', '--tellbox-control-radius': '0px',
			'--tellbox-font': '1rem/1.5 Georgia, serif',
		},
	},
	material: {
		label: 'Material dark',
		theme: {
			'--tellbox-bg': '#212121', '--tellbox-fg': '#ffffff', '--tellbox-muted': '#bdbdbd',
			'--tellbox-field-bg': '#2a2a2a', '--tellbox-border': '#8a8a8a',
			'--tellbox-accent': '#64b5f6', '--tellbox-accent-fg': '#000000',
			'--tellbox-radius': '4px', '--tellbox-control-radius': '4px',
		},
	},
};

/** Black or white, whichever reads better on the `#rrggbb` color. */
export function readableOn(hex: string): string {
	const [r, g, b] = [1, 3, 5].map(index => {
		const channel = parseInt(hex.slice(index, index + 2), 16) / 255;
		return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
	});
	const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	// Contrast with black is (L + 0.05) / 0.05, with white 1.05 / (L + 0.05); they're equal at L ≈ 0.179.
	return luminance > 0.179 ? '#000000' : '#ffffff';
}

export function themeCss(theme: Theme): string {
	const lines = Object.entries(theme).map(([name, value]) => `  ${name}: ${value};`);
	return lines.length ? `tellbox-widget {\n${lines.join('\n')}\n}` : '/* No overrides: the widget follows the page’s light or dark scheme. */';
}

export function mountPlayground(root: HTMLElement): void {
	const style = document.createElement('style');
	document.head.append(style);
	const accent = root.querySelector<HTMLInputElement>('input[data-accent]');
	const radius = root.querySelector<HTMLInputElement>('input[data-radius]');
	const output = root.querySelector<HTMLElement>('[data-css]');
	const preview = root.querySelector<HTMLIFrameElement>('iframe[data-preview]');
	let base: Theme = {};
	let overrides: Theme = {};

	function update() {
		const theme = { ...base, ...overrides };
		const css = themeCss(theme);
		style.textContent = Object.keys(theme).length ? css : '';
		if (output) output.textContent = css;
		const previewStyle = preview?.contentDocument?.getElementById('tellbox-theme');
		if (previewStyle) previewStyle.textContent = style.textContent;
	}

	function choose(name: string) {
		base = presets[name]?.theme ?? {};
		overrides = {};
		for (const button of root.querySelectorAll<HTMLElement>('[data-preset]')) {
			button.setAttribute('aria-pressed', String(button.dataset.preset === name));
		}
		if (accent) accent.value = /^#[0-9a-f]{6}$/i.test(base['--tellbox-accent'] ?? '') ? base['--tellbox-accent'] : '#0758a8';
		if (radius) radius.value = String(parseInt(base['--tellbox-radius'] ?? '12', 10));
		update();
	}

	root.addEventListener('click', event => {
		const target = (event.target as HTMLElement).closest<HTMLElement>('[data-open], [data-preset]');
		if (!target) return;
		if (target.dataset.preset !== undefined) choose(target.dataset.preset);
		else void window.Tellbox?.open({ category: target.dataset.open });
	});
	accent?.addEventListener('input', () => {
		overrides['--tellbox-accent'] = accent.value;
		overrides['--tellbox-accent-fg'] = readableOn(accent.value);
		update();
	});
	radius?.addEventListener('input', () => {
		overrides['--tellbox-radius'] = `${radius.value}px`;
		update();
	});
	preview?.addEventListener('load', update);
	window.addEventListener('message', event => {
		const height = event.data?.tellboxPreviewHeight;
		if (!preview || event.origin !== location.origin || event.source !== preview.contentWindow || typeof height !== 'number') return;
		// The preview page puts .75rem above the dialog; leave the same below it.
		preview.style.height = `calc(${Math.ceil(height)}px + 1.5rem + 2px)`;
	});
	choose('default');
}

declare global {
	interface Window {
		Tellbox?: { open(options?: { category?: string }): Promise<void> };
	}
}
