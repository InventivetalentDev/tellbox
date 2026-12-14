import { cleanContext, collectSystemInfo, createClient, loadTurnstile, TellboxError } from './core.ts';
import type { Client, Draft, Envelope, PublicForm, Rating } from './core.ts';
import { resolveLang, strings, type Strings } from './strings.ts';

const tag = 'tellbox-widget';

const css = `
	:host { color-scheme: light dark; }
	:host([theme="light"]) { color-scheme: light; }
	:host([theme="dark"]) { color-scheme: dark; }
	dialog {
		--_accent: var(--tellbox-accent, light-dark(#0758a8, #a4caff));
		--_border: var(--tellbox-border, light-dark(#767676, #999));
		--_control-radius: var(--tellbox-control-radius, .375rem);
		box-sizing: border-box;
		width: min(28rem, calc(100% - 1rem));
		max-height: calc(100% - 1rem);
		padding: 1.25rem;
		background: var(--tellbox-bg, light-dark(#fff, #202124));
		color: var(--tellbox-fg, light-dark(#202124, #f1f3f4));
		border: 1px solid var(--_border);
		border-radius: var(--tellbox-radius, .75rem);
		box-shadow: 0 .75rem 2.5rem rgb(0 0 0 / .35);
		font: var(--tellbox-font, 1rem/1.45 system-ui, sans-serif);
		overflow-wrap: anywhere;
	}
	dialog::backdrop { background: rgb(0 0 0 / .55); }
	header { display: flex; justify-content: space-between; align-items: center; gap: .5rem; }
	h2 { margin: 0; font-size: 1.25rem; }
	.body { display: grid; gap: .75rem; margin-top: 1rem; }
	form { display: grid; gap: 1rem; }
	fieldset { display: flex; flex-wrap: wrap; gap: .5rem; margin: 0; padding: 0; min-width: 0; border: 0; }
	fieldset.answers { display: grid; gap: 1rem; }
	fieldset.answers:disabled { opacity: .6; }
	legend, [part="message"], [part="contact"] { font-size: .875rem; font-weight: 600; }
	legend { padding: 0; margin-bottom: .5rem; }
	[part="message"], [part="contact"] { display: grid; gap: .375rem; }
	:is([part="categories"], [part="rating"]) label {
		display: inline-flex; align-items: center; gap: .375rem;
		padding: .375rem .75rem; border: 1px solid var(--_border); border-radius: var(--_control-radius);
		cursor: pointer;
	}
	:is([part="categories"], [part="rating"]) label:has(:checked) { border-color: var(--_accent); background: color-mix(in srgb, var(--_accent) 16%, transparent); }
	button, input, textarea { font: inherit; accent-color: var(--_accent); }
	textarea, input[type="email"] {
		display: block; box-sizing: border-box; width: 100%; padding: .5rem .625rem;
		color: inherit; background: var(--tellbox-field-bg, light-dark(#fff, #2a2b2e));
		border: 1px solid var(--_border); border-radius: var(--_control-radius);
		font-size: 1rem; font-weight: 400;
	}
	textarea { resize: vertical; }
	p { margin: 0; }
	/* Kept in the page so screen readers announce errors; collapses the form gap while empty. */
	[part="status"]:empty { margin-top: -1rem; }
	small, [part="privacy"], [part="system"] { font-size: .875rem; }
	small, [part="privacy"] { color: var(--tellbox-muted, light-dark(#52565a, #bdc1c6)); }
	[part="contact"] + small { margin-top: -.625rem; }
	a { color: var(--_accent); }
	summary { cursor: pointer; }
	button {
		justify-self: start; padding: .5rem 1rem; font-weight: 600; color: inherit; cursor: pointer;
		background: transparent; border: 1px solid var(--_border); border-radius: var(--_control-radius);
	}
	button:hover:not(:disabled) { background: color-mix(in srgb, currentColor 8%, transparent); }
	button.primary { color: var(--tellbox-accent-fg, light-dark(#fff, #0b1d33)); background: var(--_accent); border-color: var(--_accent); }
	button.primary:hover:not(:disabled) { background: color-mix(in srgb, var(--_accent) 88%, currentColor); }
	button:disabled { opacity: .6; cursor: default; }
	[part="close"] { padding: .25rem .5rem; border-color: transparent; }
	[part="success"] { display: grid; gap: .75rem; }
	[part="success"] div { display: flex; gap: .5rem; }
	:focus-visible { outline: 2px solid var(--_accent); outline-offset: 2px; }
`;

function element<K extends keyof HTMLElementTagNameMap>(name: K, text?: string, part?: string): HTMLElementTagNameMap[K] {
	const node = document.createElement(name);
	if (text !== undefined) node.textContent = text;
	if (part) node.setAttribute('part', part);
	return node;
}

function button(text: string, action: () => void, part?: string) {
	const node = element('button', text, part);
	node.type = 'button';
	node.addEventListener('click', action);
	return node;
}

function radio(group: string, value: string, text: string, checked: boolean) {
	const input = element('input');
	input.type = 'radio';
	input.name = group;
	input.value = value;
	input.checked = checked;
	const label = element('label');
	label.append(input, ' ', text);
	return { label, input };
}

export class TellboxWidget extends HTMLElement {
	translations?: Partial<Strings>;
	context?: Record<string, unknown> | (() => Record<string, unknown>);

	#dialog = element('dialog', undefined, 'dialog');
	#title = element('h2', undefined, 'title');
	#closeButton = button('', () => this.close(), 'close');
	#body = Object.assign(element('div'), { className: 'body' });
	#container = element('div');
	#opener?: Element | null;
	#lang: 'en' | 'de' = 'en';
	#text = strings.en;
	#theme: 'light' | 'dark' | 'auto' = 'auto';
	#client?: Client;
	#form?: PublicForm;
	#loading?: Promise<void>;
	#requestedCategory?: string;
	#openContext?: Record<string, unknown>;
	#draft: Draft = { category: '' };
	#pending?: { key: string; envelope: Omit<Envelope, 'turnstileToken'> };
	#sending = false;
	#code?: string;
	#status?: HTMLElement;
	#submit?: HTMLButtonElement;
	#answers?: HTMLFieldSetElement;
	#turnstile?: Awaited<ReturnType<typeof loadTurnstile>>;
	#challenge?: { key: string; id: string };
	#token?: string;
	#verificationFailed = false;
	#tokenWaiter?: { resolve: (token: string) => void; reject: (error: TellboxError) => void };

	constructor() {
		super();
		const root = this.attachShadow({ mode: 'open' });
		const header = element('header');
		this.#title.id = 'tellbox-title';
		header.append(this.#title, this.#closeButton);
		this.#dialog.setAttribute('aria-labelledby', this.#title.id);
		this.#dialog.append(header, this.#body);
		this.#dialog.addEventListener('cancel', event => {
			event.preventDefault();
			this.close();
		});
		root.append(element('style', css), this.#dialog);
		this.#container.slot = 'turnstile';
	}

	async open(options?: { category?: string; context?: Record<string, unknown> }): Promise<void> {
		this.#requestedCategory = options?.category;
		this.#openContext = options?.context;
		if (!this.#dialog.open) {
			this.#opener = document.activeElement;
			while (this.#opener?.shadowRoot?.activeElement) this.#opener = this.#opener.shadowRoot.activeElement;
			this.#lang = resolveLang(this.getAttribute('lang'));
			const base = strings[this.#lang];
			this.#text = { ...base, ...this.translations, errors: { ...base.errors, ...this.translations?.errors } };
			const theme = this.getAttribute('theme');
			this.#theme = theme === 'light' || theme === 'dark' ? theme : 'auto';
			this.#title.textContent = this.#text.title;
			this.#closeButton.textContent = this.#text.close;
			if (!this.#container.parentNode) this.append(this.#container);
			this.#dialog.showModal();
		}
		this.#client ??= createClient({
			site: this.getAttribute('site') ?? '',
			endpoint: this.getAttribute('endpoint') ?? location.origin,
		});
		if (this.#form) {
			this.#selectCategory(this.#requestedCategory ?? this.#draft.category);
			this.#renderForm();
		} else {
			await this.#loadForm();
		}
	}

	close(): void {
		if (!this.#dialog.open) return;
		this.#dialog.close();
		(this.#opener as HTMLElement | null)?.focus?.();
		this.#opener = undefined;
	}

	#loadForm(changed = false): Promise<void> {
		return this.#loading ??= this.#fetchForm(changed).finally(() => { this.#loading = undefined; });
	}

	async #fetchForm(changed: boolean) {
		this.#form = undefined;
		this.#status = undefined;
		this.#body.replaceChildren(element('p', this.#text.loading));
		try {
			this.#form = await this.#client!.getForm();
		} catch {
			this.#body.replaceChildren(element('p', this.#text.loadFailed), button(this.#text.retry, () => {
				void this.#loadForm(changed);
			}));
			return;
		}
		this.#selectCategory(changed ? this.#draft.category : this.#requestedCategory ?? this.#draft.category);
		if (!this.#form.contact) delete this.#draft.contact;
		this.#showError(changed ? 'form_changed' : undefined);
		this.#renderForm();
		void this.#startVerification(this.#form.turnstileSiteKey).catch(() => this.#showError('verification_unavailable'));
	}

	#selectCategory(category?: string) {
		const form = this.#form!;
		this.#draft.category = form.categories.some(item => item.id === category) ? category! : form.defaultCategory;
		const selected = this.#draft.category;
		if (form.rating?.kind !== this.#draft.rating?.kind || !form.rating?.categories.includes(selected)) delete this.#draft.rating;
		if (!form.systemInfo?.categories.includes(selected)) delete this.#draft.includeSystem;
	}

	#renderForm() {
		const config = this.#form!;
		const text = this.#text;
		const draft = this.#draft;
		const form = element('form');
		const answers = this.#answers = element('fieldset');
		answers.className = 'answers';
		// This fieldset only exists to disable every answer at once while sending, so it is not announced as a group.
		answers.setAttribute('role', 'none');
		const categories = element('fieldset', undefined, 'categories');
		categories.append(element('legend', text.categoryLegend));
		for (const { id, label } of config.categories) {
			const custom = this.translations?.categories ?? {};
			const builtIn = strings[this.#lang].categories;
			const name = label?.[this.#lang] ?? (Object.hasOwn(custom, id) ? custom[id] : undefined)
				?? (Object.hasOwn(builtIn, id) ? builtIn[id] : id);
			const { input, label: choice } = radio('category', id, name, draft.category === id);
			categories.append(choice);
			input.addEventListener('change', () => {
				this.#selectCategory(id);
				this.#showError();
				this.#renderForm();
				this.#body.querySelector<HTMLInputElement>('input[name="category"]:checked')?.focus();
			});
		}
		answers.append(categories);
		if (config.rating?.categories.includes(draft.category)) answers.append(this.#renderRating(config.rating.kind));

		const required = config.categories.find(item => item.id === draft.category)!.requiresText;
		const message = element('textarea');
		message.name = 'message';
		message.maxLength = 2000;
		message.rows = 4;
		message.value = draft.message ?? '';
		message.addEventListener('input', () => { draft.message = message.value; });
		const messageLabel = element('label', required ? text.message : text.messageOptional, 'message');
		messageLabel.append(message);
		answers.append(messageLabel);

		if (config.contact) {
			const contact = element('input');
			contact.name = 'contact';
			contact.type = 'email';
			contact.maxLength = 254;
			contact.setAttribute('aria-describedby', 'tellbox-contact-hint');
			contact.value = draft.contact ?? '';
			contact.addEventListener('input', () => { draft.contact = contact.value; });
			const label = element('label', text.contact, 'contact');
			label.append(contact);
			const hint = element('small', text.contactHint);
			hint.id = 'tellbox-contact-hint';
			answers.append(label, hint);
		}

		if (config.systemInfo?.categories.includes(draft.category)) {
			const system = element('div', undefined, 'system');
			const checkbox = element('input');
			checkbox.type = 'checkbox';
			checkbox.checked = draft.includeSystem ?? false;
			checkbox.addEventListener('change', () => {
				draft.includeSystem = checkbox.checked;
				if (checkbox.checked) draft.system ??= collectSystemInfo();
			});
			const label = element('label');
			label.append(checkbox, ' ', text.system);
			const details = element('details');
			const values = element('ul');
			details.append(element('summary', text.systemPreview), values);
			details.addEventListener('toggle', () => {
				if (!details.open) return;
				values.replaceChildren(...Object.entries(draft.system ??= collectSystemInfo()).map(([key, value]) =>
					element('li', `${key}: ${typeof value === 'object' ? `${value.width} × ${value.height}` : value}`),
				));
			});
			system.append(label, details);
			answers.append(system);
		}

		const privacy = element('p', text.privacy, 'privacy');
		const privacyUrl = this.getAttribute('privacy-url');
		if (privacyUrl) {
			const link = element('a', text.privacyLink);
			link.href = privacyUrl;
			link.target = '_blank';
			link.rel = 'noopener';
			privacy.append(' ', link);
		}
		const slot = element('slot');
		slot.name = 'turnstile';
		this.#status = element('p', undefined, 'status');
		this.#status.setAttribute('role', 'status');
		this.#status.setAttribute('aria-live', 'polite');
		this.#submit = element('button', undefined, 'submit');
		this.#submit.type = 'submit';
		this.#submit.className = 'primary';
		this.#updateSubmit();
		form.append(answers, privacy, slot, this.#status, this.#submit);
		form.addEventListener('submit', event => {
			event.preventDefault();
			void this.#send(message, required);
		});
		this.#body.replaceChildren(form);
		// Set the text after the live region is in the page, so screen readers announce it.
		this.#showError(this.#code);
	}

	#renderRating(kind: Rating['kind']) {
		const text = this.#text;
		const group = element('fieldset', undefined, 'rating');
		group.append(element('legend', text.ratingLegend));
		const ratings: Rating[] = kind === 'thumbs'
			? [{ kind, value: 'up' }, { kind, value: 'down' }]
			: ([1, 2, 3, 4, 5] as const).map(value => ({ kind, value }));
		for (const rating of ratings) {
			const { value } = rating;
			const name = value === 'up' ? text.thumbsUp : value === 'down' ? text.thumbsDown : text.star.replace('{n}', String(value));
			const { input, label } = radio('rating', String(value), name, this.#draft.rating?.value === value);
			input.addEventListener('change', () => {
				if (input.checked) this.#draft.rating = rating;
			});
			input.addEventListener('click', () => {
				if (this.#draft.rating?.value !== value) return;
				input.checked = false;
				delete this.#draft.rating;
			});
			group.append(label);
		}
		return group;
	}

	async #startVerification(key: string) {
		const turnstile = this.#turnstile ??= await loadTurnstile();
		if (this.#challenge?.key === key) return;
		if (this.#challenge) turnstile.remove(this.#challenge.id);
		this.#token = undefined;
		this.#verificationFailed = false;
		const id = turnstile.render(this.#container, {
			sitekey: key, action: 'feedback', appearance: 'interaction-only', language: this.#lang, theme: this.#theme,
			callback: token => {
				this.#token = token;
				this.#verificationFailed = false;
				this.#tokenWaiter?.resolve(token);
			},
			'error-callback': () => {
				this.#token = undefined;
				this.#verificationFailed = true;
				this.#showError('verification_failed');
				this.#tokenWaiter?.reject(new TellboxError('verification_failed'));
			},
			'expired-callback': () => this.#resetVerification(),
		});
		this.#challenge = { key, id };
	}

	#resetVerification() {
		this.#token = undefined;
		this.#verificationFailed = false;
		if (this.#challenge) this.#turnstile!.reset(this.#challenge.id);
	}

	#takeToken(): Promise<string> {
		if (this.#token) return Promise.resolve(this.#token);
		return new Promise((resolve, reject) => {
			this.#tokenWaiter = { resolve, reject };
			if (this.#verificationFailed) this.#resetVerification();
		});
	}

	#showError(code?: string) {
		this.#code = code;
		if (this.#status) {
			this.#status.textContent = !code ? '' : Object.hasOwn(strings.en.errors, code)
				? this.#text.errors[code] : this.#text.errors.generic;
		}
	}

	#updateSubmit() {
		if (this.#answers) this.#answers.disabled = this.#sending;
		if (!this.#submit) return;
		this.#submit.disabled = this.#sending;
		this.#submit.textContent = this.#sending ? this.#text.sending : this.#text.send;
	}

	async #send(message: HTMLTextAreaElement, required: boolean) {
		if (this.#sending) return;
		const draft = this.#draft;
		if (!draft.message?.trim() && (required || !draft.rating)) {
			this.#showError(required ? 'message_required' : 'empty');
			message.focus();
			return;
		}

		const form = this.#form!;
		this.#sending = true;
		this.#updateSubmit();
		this.#showError();
		let prepared = false;
		try {
			// Context is captured with the envelope, like the page URL, so a retry of an unchanged draft keeps its request ID.
			const key = JSON.stringify({ ...draft, system: draft.includeSystem ? draft.system : undefined });
			if (this.#pending?.key !== key) {
				const context = typeof this.context === 'function' ? this.context() : this.context;
				this.#pending = { key, envelope: this.#client!.prepare(form, { ...draft, context: cleanContext({ ...context, ...this.#openContext }) }) };
			}
			prepared = true;
			let receipt: string;
			try {
				await this.#startVerification(form.turnstileSiteKey);
				const token = await this.#takeToken();
				const { id } = await this.#client!.send(this.#pending.envelope, token);
				receipt = id;
			} finally {
				this.#tokenWaiter = undefined;
				this.#resetVerification();
			}
			this.#pending = undefined;
			this.#draft = { category: '' };
			this.#showError();
			this.#renderSuccess(receipt);
		} catch (error) {
			const code = prepared && error instanceof TellboxError ? error.code : 'generic';
			if (code === 'form_changed' || code === 'request_id_conflict') this.#pending = undefined;
			if (code === 'form_changed') await this.#loadForm(true);
			else this.#showError(code);
		} finally {
			this.#sending = false;
			this.#updateSubmit();
			// Disabling the focused Send button moves focus out of the dialog; bring it back for keyboard users.
			if (this.#dialog.open && !this.shadowRoot!.activeElement && !this.contains(document.activeElement)) this.#submit?.focus();
		}
	}

	#renderSuccess(id: string) {
		this.#status = undefined;
		const text = this.#text;
		const view = element('div', undefined, 'success');
		const copy = button(text.copy, async () => {
			await navigator.clipboard.writeText(id);
			copy.textContent = text.copied;
		});
		const done = button(text.done, () => this.close());
		done.className = 'primary';
		const actions = element('div');
		actions.append(copy, done);
		view.append(element('p', text.success), element('p', `${text.reference}: ${id}`), actions);
		this.#body.replaceChildren(view);
		done.focus();
	}
}

export function defineWidget(): void {
	if (!customElements.get(tag)) customElements.define(tag, TellboxWidget);
}

defineWidget();
