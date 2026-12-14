// Live theme controls for the drop-in widget on the demo page.
// Markup contract, all inside `root`:
// - `[data-open="<category>"]` buttons open the widget on that category.
// - `[data-preset="<name>"]` buttons apply a preset; the active one gets `aria-pressed="true"`.
// - `input[data-accent]` (type color) and `input[data-radius]` (type range, px) adjust the current preset.
// - `[data-css]` shows the CSS a site would add for the current look.
export type Theme = Record<string, string>;

export const presets: Record<string, { label: string; theme: Theme }> = {
	default: { label: 'Default', theme: {} },
	midnight: {
		label: 'Midnight',
		theme: {
			'--tellbox-bg': '#0f172a', '--tellbox-fg': '#e2e8f0', '--tellbox-muted': '#94a3b8',
			'--tellbox-field-bg': '#1e293b', '--tellbox-border': '#334155',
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
			'--tellbox-bg': '#212121', '--tellbox-fg': '#ffffff', '--tellbox-field-bg': '#2a2a2a',
			'--tellbox-accent': '#64b5f6', '--tellbox-accent-fg': '#000000',
			'--tellbox-radius': '4px', '--tellbox-control-radius': '4px',
		},
	},
};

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
	let base: Theme = {};
	let overrides: Theme = {};

	function update() {
		const theme = { ...base, ...overrides };
		const css = themeCss(theme);
		style.textContent = Object.keys(theme).length ? css : '';
		if (output) output.textContent = css;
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
		update();
	});
	radius?.addEventListener('input', () => {
		overrides['--tellbox-radius'] = `${radius.value}px`;
		update();
	});
	choose('default');
}

declare global {
	interface Window {
		Tellbox?: { open(options?: { category?: string }): Promise<void> };
	}
}
