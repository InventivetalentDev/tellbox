// A feedback form built from the page's own markup with @tellbox/core, for the demo page.
// Markup contract, all inside `root`:
// - `[data-categories]`: filled with one `button.chip` per category (`aria-pressed` marks the chosen one).
// - `[data-rating]`: hidden unless the category takes a rating; filled with rating buttons.
// - `textarea[data-message]` and `[data-message-label]` (gets "Message" or "Message (optional)").
// - `[data-contact]` wrapping an email `input`: hidden unless the site asks for contact.
// - `[data-challenge]`: where Turnstile renders when it needs the visitor.
// - `form[data-form]` submits; `[data-send]` is its submit button.
// - `[data-status]` shows progress, errors and the reference ID.
// - `[data-draft]` (optional) shows the current draft as JSON.
// `root` gets `data-state` = loading | ready | sending | sent | failed.
import { applyCategory, checkDraft, createSession, strings, TellboxError } from '@tellbox/core';
import type { Draft, PublicForm } from '@tellbox/core';

export function mountCoreDemo(root: HTMLElement, { endpoint, site }: { endpoint: string; site: string }): void {
	const lang = 'en';
	const text = strings[lang];
	const find = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector);
	const categories = find('[data-categories]')!;
	const rating = find('[data-rating]')!;
	const message = find<HTMLTextAreaElement>('textarea[data-message]')!;
	const messageLabel = find('[data-message-label]');
	const contact = find('[data-contact]');
	const contactInput = contact?.querySelector('input');
	const challenge = find('[data-challenge]')!;
	const formElement = find<HTMLFormElement>('form[data-form]')!;
	const send = find<HTMLButtonElement>('[data-send]')!;
	const status = find('[data-status]')!;
	const draftOutput = find('[data-draft]');

	const session = createSession({
		endpoint, site, lang,
		onVerificationError: () => showStatus(text.errors.verification_failed, 'failed'),
	});
	let form: PublicForm;
	let draft: Draft;
	let reloadPending = false;

	function showStatus(value: string, state: string) {
		status.textContent = value;
		root.dataset.state = state;
	}

	function errorText(error: unknown): string {
		const code = error instanceof TellboxError ? error.code : 'network';
		return Object.hasOwn(text.errors, code) ? text.errors[code] : text.errors.generic;
	}

	function button(label: string, onClick: () => void, className: string, ariaLabel?: string): HTMLButtonElement {
		const element = document.createElement('button');
		element.type = 'button';
		element.className = className;
		element.textContent = label;
		if (ariaLabel) element.setAttribute('aria-label', ariaLabel);
		element.addEventListener('click', onClick);
		return element;
	}

	// Creates the category and rating buttons once per form. `render` only updates them,
	// so a button keeps keyboard focus after it's pressed.
	let categoryButtons: { id: string; element: HTMLButtonElement }[] = [];
	let ratingButtons: { pressed: () => boolean; element: HTMLButtonElement }[] = [];
	function build() {
		categoryButtons = form.categories.map(category => ({
			id: category.id,
			element: button(
				category.label?.[lang] ?? text.categories[category.id] ?? category.id,
				() => { draft = applyCategory(form, draft, category.id); render(); },
				'chip',
			),
		}));
		categories.replaceChildren(...categoryButtons.map(item => item.element));

		if (form.rating?.kind === 'thumbs') {
			ratingButtons = (['up', 'down'] as const).map(value => ({
				pressed: () => draft.rating?.kind === 'thumbs' && draft.rating.value === value,
				element: button(
					value === 'up' ? '👍' : '👎',
					() => { draft = { ...draft, rating: { kind: 'thumbs', value } }; render(); },
					'rating',
					value === 'up' ? text.thumbsUp : text.thumbsDown,
				),
			}));
		} else if (form.rating?.kind === 'stars') {
			ratingButtons = ([1, 2, 3, 4, 5] as const).map(value => ({
				pressed: () => draft.rating?.kind === 'stars' && draft.rating.value >= value,
				element: button(
					'★',
					() => { draft = { ...draft, rating: { kind: 'stars', value } }; render(); },
					'rating',
					text.star.replace('{n}', String(value)),
				),
			}));
		} else {
			ratingButtons = [];
		}
		rating.replaceChildren(...ratingButtons.map(item => item.element));
	}

	function render() {
		for (const item of categoryButtons) item.element.setAttribute('aria-pressed', String(item.id === draft.category));
		rating.hidden = !form.rating?.categories.includes(draft.category);
		for (const item of ratingButtons) item.element.setAttribute('aria-pressed', String(item.pressed()));

		const required = form.categories.find(category => category.id === draft.category)?.requiresText;
		if (messageLabel) messageLabel.textContent = required ? text.message : text.messageOptional;
		message.required = Boolean(required);
		if (contact) contact.hidden = !form.contact;
		if (draftOutput) draftOutput.textContent = JSON.stringify(draft, null, 2);
	}

	message.addEventListener('input', () => { draft = { ...draft, message: message.value }; render(); });
	contactInput?.addEventListener('input', () => {
		draft = { ...draft, contact: contactInput.value || undefined };
		render();
	});

	formElement.addEventListener('submit', async event => {
		event.preventDefault();
		if (!form || send.disabled) return;
		// Disabled from here, so a second click can't send twice while the form reloads.
		send.disabled = true;
		try {
			if (reloadPending) {
				await reloadForm();
				if (reloadPending) return;
			}
			if (!challengeStarted) mountChallenge();
			const problem = checkDraft(form, draft);
			if (problem) return showStatus(text.errors[problem], 'failed');
			showStatus(text.sending, 'sending');
			const { id } = await session.submit(draft, { context: () => ({ demo: 'core' }) });
			showStatus(`${text.success} ${text.reference}: ${id}`, 'sent');
			draft = applyCategory(form, { category: draft.category }, draft.category);
			message.value = '';
			if (contactInput) contactInput.value = '';
			render();
		} catch (error) {
			showStatus(errorText(error), 'failed');
			if (error instanceof TellboxError && error.code === 'form_changed') await reloadForm();
		} finally {
			send.disabled = false;
		}
	});

	async function reloadForm() {
		try {
			form = await session.form({ reload: true });
		} catch (error) {
			// The next send tries again; until then the old form stays on screen.
			reloadPending = true;
			return showStatus(`${text.loadFailed} ${errorText(error)}`, 'failed');
		}
		reloadPending = false;
		draft = applyCategory(form, draft, draft.category);
		build();
		render();
		if (challengeStarted) mountChallenge();
	}

	// Turnstile loads only once the visitor starts using the form, not for every page view.
	let challengeStarted = false;
	function mountChallenge() {
		challengeStarted = true;
		session.mountChallenge(challenge).catch(() => showStatus(text.errors.verification_unavailable, 'failed'));
	}
	formElement.addEventListener('focusin', () => { if (!challengeStarted) mountChallenge(); });

	showStatus(text.loading, 'loading');
	session.form().then(loaded => {
		form = loaded;
		// Browsers can restore field contents on reload or back navigation without an input event.
		draft = applyCategory(form, {
			category: form.defaultCategory,
			message: message.value || undefined,
			contact: contactInput?.value || undefined,
		});
		build();
		render();
		showStatus('', 'ready');
	}).catch(error => showStatus(`${text.loadFailed} ${errorText(error)}`, 'failed'));
}
