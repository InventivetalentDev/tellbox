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

	function showStatus(value: string, state: string) {
		status.textContent = value;
		root.dataset.state = state;
	}

	function errorText(error: unknown): string {
		const code = error instanceof TellboxError ? error.code : 'network';
		return Object.hasOwn(text.errors, code) ? text.errors[code] : text.errors.generic;
	}

	function button(label: string, pressed: boolean, onClick: () => void, className: string): HTMLButtonElement {
		const element = document.createElement('button');
		element.type = 'button';
		element.className = className;
		element.textContent = label;
		element.setAttribute('aria-pressed', String(pressed));
		element.addEventListener('click', onClick);
		return element;
	}

	function render() {
		categories.replaceChildren(...form.categories.map(category => button(
			category.label?.[lang] ?? text.categories[category.id] ?? category.id,
			draft.category === category.id,
			() => { draft = applyCategory(form, draft, category.id); render(); },
			'chip',
		)));

		const takesRating = form.rating?.categories.includes(draft.category);
		rating.hidden = !takesRating;
		if (takesRating && form.rating?.kind === 'thumbs') {
			rating.replaceChildren(...(['up', 'down'] as const).map(value => button(
				value === 'up' ? '👍' : '👎',
				draft.rating?.kind === 'thumbs' && draft.rating.value === value,
				() => { draft = { ...draft, rating: { kind: 'thumbs', value } }; render(); },
				'rating',
			)));
			rating.querySelectorAll('button').forEach((item, index) => item.setAttribute('aria-label', index ? text.thumbsDown : text.thumbsUp));
		} else if (takesRating) {
			rating.replaceChildren(...([1, 2, 3, 4, 5] as const).map(value => button(
				'★',
				draft.rating?.kind === 'stars' && draft.rating.value >= value,
				() => { draft = { ...draft, rating: { kind: 'stars', value } }; render(); },
				'rating',
			)));
		}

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
		const problem = checkDraft(form, draft);
		if (problem) return showStatus(text.errors[problem], 'failed');
		send.disabled = true;
		showStatus(text.sending, 'sending');
		try {
			const { id } = await session.submit(draft, { context: () => ({ demo: 'core' }) });
			showStatus(`${text.success} ${text.reference}: ${id}`, 'sent');
			draft = applyCategory(form, { category: draft.category }, draft.category);
			message.value = '';
			if (contactInput) contactInput.value = '';
			render();
		} catch (error) {
			showStatus(errorText(error), 'failed');
			if (error instanceof TellboxError && error.code === 'form_changed') {
				form = await session.form({ reload: true });
				draft = applyCategory(form, draft, draft.category);
				render();
				await session.mountChallenge(challenge);
			}
		} finally {
			send.disabled = false;
		}
	});

	showStatus(text.loading, 'loading');
	session.form().then(async loaded => {
		form = loaded;
		draft = applyCategory(form, { category: form.defaultCategory });
		render();
		showStatus('', 'ready');
		await session.mountChallenge(challenge);
	}).catch(error => showStatus(`${text.loadFailed} ${errorText(error)}`, 'failed'));
}
