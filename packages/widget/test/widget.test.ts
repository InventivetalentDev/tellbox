import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';
import { strings, TellboxError, type Envelope, type PublicForm } from '@tellbox/core';
import { TellboxWidget } from '../src/widget.ts';

const endpoint = 'https://feedback.example.org';
const form: PublicForm = {
	siteId: 'example',
	revision: 1,
	categories: [
		{ id: 'bug', requiresText: true, label: { en: 'Report a bug' } },
		{ id: 'general', requiresText: false },
	],
	defaultCategory: 'bug',
	rating: { kind: 'thumbs', categories: ['general'] },
	contact: true,
	pageUrl: 'path',
	systemInfo: { categories: ['bug'] },
	turnstileSiteKey: 'example-key',
};

type Turnstile = NonNullable<Window['turnstile']>;
type Challenge = Parameters<Turnstile['render']>[1];

let widget: TellboxWidget;
let root: ShadowRoot;
let fetch: MockInstance<typeof globalThis.fetch>;
let challenge: Challenge;
let nextToken: () => void;
let render: Mock<Turnstile['render']>;
let reset: Mock<Turnstile['reset']>;

beforeEach(() => {
	let token = 0;
	nextToken = () => challenge.callback('token-' + ++token);
	render = vi.fn((_container: HTMLElement, options: Challenge) => {
		challenge = options;
		nextToken();
		return 'widget-id';
	});
	reset = vi.fn(() => nextToken());
	window.turnstile = { render, reset, remove: vi.fn() };
	fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(form));
	widget = document.createElement('tellbox-widget') as TellboxWidget;
	widget.setAttribute('site', 'example');
	widget.setAttribute('endpoint', endpoint);
	document.body.append(widget);
	root = widget.shadowRoot!;
});

afterEach(() => {
	widget.close();
	document.body.replaceChildren();
	delete window.turnstile;
	history.replaceState(null, '', '/');
	vi.restoreAllMocks();
});

function query<T extends HTMLElement>(selector: string): T {
	return root.querySelector<T>(selector)!;
}

function edit(value: string) {
	const message = query<HTMLTextAreaElement>('textarea');
	message.value = value;
	message.dispatchEvent(new Event('input', { bubbles: true }));
}

function submit() {
	query<HTMLButtonElement>('[part="submit"]').click();
}

function requests(): Envelope[] {
	return fetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));
}

async function expectStatus(message: string) {
	await vi.waitFor(() => expect(query('[part="status"]').textContent).toBe(message));
}

describe('TellboxWidget', () => {
	it('renders labeled categories, preselects a category, and mounts Turnstile in light DOM', async () => {
		expect(widget).toBeInstanceOf(TellboxWidget);
		await widget.open({ category: 'general' });
		expect(query<HTMLDialogElement>('dialog').open).toBe(true);
		expect(query('dialog').getAttribute('aria-labelledby')).toBe(query('[part="title"]').id);
		expect(query('[part="categories"]').textContent).toContain('Report a bug');
		expect(query<HTMLInputElement>('input[name="category"]:checked').value).toBe('general');
		expect(render).toHaveBeenCalledWith(widget.querySelector('div[slot="turnstile"]'), expect.objectContaining({
			sitekey: 'example-key', action: 'feedback', appearance: 'interaction-only', language: 'en', theme: 'auto',
		}));
		expect(query('slot').getAttribute('name')).toBe('turnstile');
	});

	it('shows the branding link next to the submit button unless branding is off', async () => {
		await widget.open();
		const branding = query<HTMLAnchorElement>('[part="branding"]');
		expect(branding.href).toBe('https://tellbox.dev/');
		expect(branding.parentElement).toBe(query('[part="submit"]').parentElement);
		widget.close();
		widget.setAttribute('branding', 'off');
		query<HTMLInputElement>('input[value="general"]').click();
		expect(query('[part="branding"]')).toBeNull();
	});

	it('shows rating and system controls only in their configured categories', async () => {
		await widget.open();
		expect(query('[part="rating"]')).toBeNull();
		expect(query<HTMLInputElement>('[part="system"] input').checked).toBe(false);
		query<HTMLInputElement>('input[value="general"]').click();
		expect(query('[part="system"]')).toBeNull();
		expect(query('[part="rating"]').querySelectorAll('input')).toHaveLength(2);
		const thumb = query<HTMLInputElement>('input[value="up"]');
		thumb.click();
		expect(thumb.checked).toBe(true);
		thumb.click();
		expect(thumb.checked).toBe(false);
	});

	it('keeps an accessible text label for each thumb choice', async () => {
		await widget.open({ category: 'general' });
		for (const [value, name] of [['up', strings.en.thumbsUp], ['down', strings.en.thumbsDown]]) {
			const [label] = query<HTMLInputElement>(`input[value="${value}"]`).labels!;
			expect(label.textContent?.trim()).toBe(name);
			expect(label.querySelector('.sr-only')?.textContent).toBe(name);
			expect(label.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
		}
	});

	it('posts the system values shown in the preview after the viewport changes', async () => {
		fetch.mockResolvedValueOnce(Response.json({ id: 'receipt' }, { status: 201 }));
		const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(800);
		vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(600);
		await widget.open();
		const details = query<HTMLDetailsElement>('[part="system"] details');
		details.open = true;
		details.dispatchEvent(new Event('toggle'));
		const preview = Array.from(details.querySelectorAll('li'), item => item.textContent);
		expect(preview).toContain('viewport: 800 × 600');

		width.mockReturnValue(512);
		query<HTMLInputElement>('[part="system"] input').click();
		edit('Example feedback');
		submit();
		await vi.waitFor(() => expect(query('[part="success"]').textContent).toContain('receipt'));
		const [posted] = requests();
		expect(Object.entries(posted.system!).map(([key, value]) =>
			`${key}: ${typeof value === 'object' ? `${value.width} × ${value.height}` : value}`,
		)).toEqual(preview);
	});

	it('lets the user retry a failed form load', async () => {
		fetch.mockReset().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json(form));
		await widget.open({ category: 'general' });
		expect(query('dialog').textContent).toContain(strings.en.loadFailed);
		query<HTMLButtonElement>('dialog div button').click();
		await vi.waitFor(() => expect(query<HTMLInputElement>('input[name="category"]:checked').value).toBe('general'));
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('blocks submission without a required message and moves focus to the textarea', async () => {
		await widget.open();
		edit('   ');
		submit();
		await expectStatus(strings.en.errors.message_required);
		expect(requests()).toHaveLength(0);
		expect(root.activeElement).toBe(query('textarea'));
	});

	it('shows the receipt and starts a fresh draft on the next open', async () => {
		fetch.mockResolvedValueOnce(Response.json({ id: 'receipt-1' }, { status: 201 }));
		await widget.open();
		edit('Example feedback');
		submit();
		await vi.waitFor(() => expect(query('[part="success"]').textContent).toContain('receipt-1'));
		expect(reset).toHaveBeenCalledTimes(1);
		widget.close();
		await widget.open();
		expect(query<HTMLTextAreaElement>('textarea').value).toBe('');
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('retries the same body with a fresh token after a network error, even if page and system data change', async () => {
		fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({ id: 'receipt-1' }, { status: 200 }));
		await widget.open();
		query<HTMLInputElement>('[part="system"] input').click();
		edit('Example feedback');
		submit();
		await expectStatus(strings.en.errors.network);
		expect(reset).toHaveBeenCalledTimes(1);

		history.replaceState(null, '', '/other-page');
		vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(512);
		submit();
		await vi.waitFor(() => expect(query('[part="success"]').textContent).toContain('receipt-1'));
		const [first, second] = requests();
		expect(first.system).toBeDefined();
		expect(first.turnstileToken).not.toBe(second.turnstileToken);
		expect(JSON.stringify(second)).toBe(JSON.stringify({ ...first, turnstileToken: second.turnstileToken }));
		expect(reset).toHaveBeenCalledTimes(2);
	});

	it('keeps the request ID on retry when the context callback returns new values', async () => {
		fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({ id: 'receipt-3' }, { status: 201 }));
		let calls = 0;
		widget.context = () => ({ route: 'call-' + ++calls });
		await widget.open();
		edit('Example feedback');
		submit();
		await expectStatus(strings.en.errors.network);
		submit();
		await vi.waitFor(() => expect(query('[part="success"]').textContent).toContain('receipt-3'));
		const [first, second] = requests();
		expect(second.requestId).toBe(first.requestId);
		expect(second.context).toEqual({ route: 'call-1' });
	});

	it('keeps the request ID when the unchecked system preview is opened before retry', async () => {
		fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({ id: 'receipt' }));
		await widget.open();
		edit('Example feedback');
		submit();
		await expectStatus(strings.en.errors.network);
		const details = query<HTMLDetailsElement>('[part="system"] details');
		details.open = true;
		details.dispatchEvent(new Event('toggle'));
		submit();
		await vi.waitFor(() => expect(query('[part="success"]').textContent).toContain('receipt'));
		const [first, second] = requests();
		expect(second.requestId).toBe(first.requestId);
		expect(second.system).toBeUndefined();
	});

	it('shows the generic error without posting when the host context callback throws', async () => {
		widget.context = () => { throw new TellboxError('form_changed'); };
		await widget.open();
		edit('Example feedback');
		submit();
		await expectStatus(strings.en.errors.generic);
		expect(requests()).toHaveLength(0);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('assigns a new request ID when the user edits a failed draft', async () => {
		fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({ id: 'receipt-2' }, { status: 201 }));
		await widget.open();
		edit('First version');
		submit();
		await expectStatus(strings.en.errors.network);
		edit('Second version');
		submit();
		await vi.waitFor(() => expect(query('[part="success"]').textContent).toContain('receipt-2'));
		const [first, second] = requests();
		expect(second.requestId).not.toBe(first.requestId);
		expect(second.message).toBe('Second version');
	});

	it('discards a conflicting request ID and shows the generic error', async () => {
		fetch.mockResolvedValueOnce(Response.json({ error: 'request_id_conflict' }, { status: 409 }))
			.mockResolvedValueOnce(Response.json({ id: 'receipt-5' }, { status: 201 }));
		await widget.open();
		edit('Example feedback');
		submit();
		await expectStatus(strings.en.errors.generic);
		submit();
		await vi.waitFor(() => expect(query('[part="success"]').textContent).toContain('receipt-5'));
		const [first, second] = requests();
		expect(second.requestId).not.toBe(first.requestId);
	});

	it('reloads a changed form and resubmits the retained draft with the new revision', async () => {
		fetch.mockResolvedValueOnce(Response.json({ error: 'form_changed' }, { status: 409 }))
			.mockResolvedValueOnce(Response.json({ ...form, revision: 2, systemInfo: null }))
			.mockResolvedValueOnce(Response.json({ id: 'receipt-3' }, { status: 201 }));
		await widget.open();
		query<HTMLInputElement>('[part="system"] input').click();
		edit('Retain this feedback');
		submit();
		await expectStatus(strings.en.errors.form_changed);
		expect(query<HTMLTextAreaElement>('textarea').value).toBe('Retain this feedback');
		expect(query('[part="system"]')).toBeNull();
		expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/form'))).toHaveLength(2);

		submit();
		await vi.waitFor(() => expect(query('[part="success"]').textContent).toContain('receipt-3'));
		const [first, second] = requests();
		expect(second.requestId).not.toBe(first.requestId);
		expect(second.formRevision).toBe(2);
		expect(second.message).toBe(first.message);
		expect(second.system).toBeUndefined();
	});

	it('retains the draft after Escape and restores focus inside the opener’s shadow root', async () => {
		const host = document.createElement('div');
		const opener = document.createElement('button');
		host.attachShadow({ mode: 'open' }).append(opener);
		document.body.append(host);
		opener.focus();
		await widget.open({ category: 'general' });
		edit('Keep this draft');
		query('textarea').focus();

		query('dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
		expect(query<HTMLDialogElement>('dialog').open).toBe(false);
		expect(host.shadowRoot!.activeElement).toBe(opener);
		await widget.open();
		expect(query<HTMLInputElement>('input[name="category"]:checked').value).toBe('general');
		expect(query<HTMLTextAreaElement>('textarea').value).toBe('Keep this draft');
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('waits for verification before posting a prepared draft', async () => {
		render.mockImplementationOnce((_container, options) => {
			challenge = options;
			return 'widget-id';
		});
		fetch.mockResolvedValueOnce(Response.json({ id: 'receipt-4' }, { status: 201 }));
		await widget.open();
		edit('Example feedback');
		submit();
		expect(query<HTMLButtonElement>('[part="submit"]').disabled).toBe(true);
		expect(requests()).toHaveLength(0);
		nextToken();
		await vi.waitFor(() => expect(query('[part="success"]').textContent).toContain('receipt-4'));
	});

	it('locks the answers during a token wait and unlocks them after a failed send', async () => {
		render.mockImplementationOnce((_container, options) => {
			challenge = options;
			return 'widget-id';
		});
		fetch.mockRejectedValueOnce(new Error('offline'));
		await widget.open();
		edit('Example feedback');
		submit();
		expect(query('textarea').closest('fieldset:disabled')).toBeTruthy();
		expect(query('fieldset.answers').getAttribute('role')).toBe('none');
		await widget.open();
		expect(query('textarea').closest('fieldset:disabled')).toBeTruthy();
		expect(requests()).toHaveLength(0);

		nextToken();
		await expectStatus(strings.en.errors.network);
		expect(query('textarea').closest('fieldset:disabled')).toBeNull();
	});
});
