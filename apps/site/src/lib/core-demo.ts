// The home page's @tellbox/core demo: three UIs built from the page's own markup, sharing one session
// and one Turnstile challenge. A log lists each call the client makes, to show what @tellbox/core does
// and what the page does itself.
//
// Markup contract, all inside `root` (see src/components/CoreDemo.astro):
// - `[role="tab"]` buttons with `aria-controls` pointing at `[role="tabpanel"]` sections.
// - `[data-view="form"]`: `[data-categories]` and `[data-rating]` (filled with buttons), `textarea[data-message]`,
//   `[data-message-label]`, `[data-contact]` wrapping an email input, `form[data-form]` and `[data-send]`.
// - `[data-view="helpful"]`: `[data-thumb="up|down"]` buttons, `[data-more]` with `input[data-comment]`,
//   and `form[data-helpful-form]`.
// - `[data-view="error"]`: `[data-report]` toggles `form[data-error-form]`, which has `textarea[data-message]`
//   and `[data-system]` wrapping `input[data-include-system]` and `details[data-system-preview]` with a `pre`.
// - Each view has a `[data-status]`. `[data-challenge]` is where Turnstile renders when it needs the visitor.
// - `ol[data-log]` gets one item per call, tagged with the example that made it.
// `root` gets `data-state` = loading | ready | sending | sent | failed, and `data-tab` = the selected view.
import { applyCategory, checkDraft, collectSystemInfo, createSession, strings, TellboxError } from '@tellbox/core';
import type { Draft, PublicForm } from '@tellbox/core';

type ViewId = 'form' | 'helpful' | 'error';

type View = {
	id: ViewId;
	/** Builds or rebuilds the view for a newly loaded form, keeping what the visitor entered. */
	setup(form: PublicForm): void;
	status: HTMLElement;
};

const lang = 'en';
const text = strings[lang];
const LOG_LIMIT = 6;
const viewLabels: Record<ViewId | 'shared', string> = { form: 'Form', helpful: 'Helpful?', error: 'Error', shared: 'Shared' };

export function mountCoreDemo(root: HTMLElement, { endpoint, site }: { endpoint: string; site: string }): void {
	const challenge = root.querySelector<HTMLElement>('[data-challenge]')!;
	const logList = root.querySelector<HTMLOListElement>('[data-log]')!;
	let form: PublicForm | undefined;
	// Set when reloading the form failed; the next send loads it again first.
	let loadPending = false;
	let loadFailedStatus: HTMLElement | undefined;
	let sending = false;
	// A view that was told to wait for another example's send; cleared when that send ends.
	let waitingStatus: HTMLElement | undefined;
	let activeStatus: HTMLElement | undefined;

	const session = createSession({
		endpoint, site, lang,
		onVerificationError: () => { if (activeStatus) showStatus(activeStatus, text.errors.verification_failed, 'failed'); },
	});

	/** Adds a log line for a call made by one example, or `shared` by all; the returned function fills in its result. */
	function log(view: ViewId | 'shared', call: string, result?: string): (result: string) => void {
		const item = document.createElement('li');
		item.dataset.view = view;
		const tag = document.createElement('span');
		tag.className = 'core-demo__log-tag';
		tag.textContent = viewLabels[view];
		const code = document.createElement('code');
		code.textContent = call;
		const outcome = document.createElement('span');
		item.append(tag, code, outcome);
		const settle = (value: string) => { outcome.textContent = `→ ${value}`; };
		if (result !== undefined) settle(result);
		logList.append(item);
		while (logList.children.length > LOG_LIMIT) logList.firstElementChild!.remove();
		return settle;
	}

	function brief(draft: Draft): string {
		const json = JSON.stringify(draft);
		return json.length > 90 ? `${json.slice(0, 89)}…}` : json;
	}

	function logApply(view: ViewId, draft: Draft, category: string): Draft {
		const next = applyCategory(form!, draft, category);
		log(view, `applyCategory(form, draft, '${category}')`, brief(next));
		return next;
	}

	function showStatus(status: HTMLElement, value: string, state: string) {
		status.textContent = value;
		root.dataset.state = state;
	}

	function errorText(code: string): string {
		return Object.hasOwn(text.errors, code) ? text.errors[code] : text.errors.generic;
	}

	// Turnstile loads only once the visitor starts using one of the examples, not for every page view.
	let challengeMounted: Promise<void> | undefined;
	function mountChallenge(): Promise<void> {
		if (!challengeMounted) {
			const settle = log('shared', 'mountChallenge(challenge)');
			challengeMounted = session.mountChallenge(challenge).then(
				() => settle('Turnstile ready, usually invisible'),
				error => {
					challengeMounted = undefined;
					settle(error instanceof TellboxError ? `TellboxError: ${error.code}` : 'failed');
					throw error;
				},
			);
		}
		return challengeMounted;
	}
	// Clicks and typing count as using an example; focus alone and opening "Show the code" don't.
	for (const panel of root.querySelectorAll('[role="tabpanel"]')) {
		for (const type of ['click', 'input']) {
			panel.addEventListener(type, event => {
				if (!form || (event.target as Element).closest('.core-demo__code')) return;
				void mountChallenge().catch(() => {});
			});
		}
	}

	/** Sends a draft for a view. Resolves with the reference ID, or undefined when it wasn't sent. */
	async function send(view: View, draft: Draft, context: Record<string, string>): Promise<string | undefined> {
		if (!form) return;
		if (sending) {
			if (activeStatus !== view.status) {
				view.status.textContent = 'Another example is sending. Try again in a moment.';
				waitingStatus = view.status;
			}
			return;
		}
		activeStatus = view.status;
		const problem = checkDraft(form, draft);
		log(view.id, 'checkDraft(form, draft)', problem ? `'${problem}'` : 'undefined (ready to send)');
		if (problem) {
			showStatus(view.status, text.errors[problem], 'failed');
			return;
		}
		sending = true;
		showStatus(view.status, text.sending, 'sending');
		let settle: ((result: string) => void) | undefined;
		try {
			if (loadPending) {
				// The draft was checked against the old form; let the visitor review it against the new one.
				if (await loadForm(true)) showStatus(view.status, text.errors.form_changed, 'failed');
				return;
			}
			await mountChallenge();
			settle = log(view.id, `submit(${brief(draft)}, { context: ${JSON.stringify(context)} })`);
			const { id } = await session.submit(draft, { context: () => context });
			settle(`{ id: '${id.slice(0, 8)}…' }`);
			showStatus(view.status, `${text.success} ${text.reference}: ${id}`, 'sent');
			return id;
		} catch (error) {
			const code = error instanceof TellboxError ? error.code : 'network';
			settle?.(`TellboxError: ${code}`);
			showStatus(view.status, errorText(code), 'failed');
			if (code === 'form_changed') await loadForm(true);
		} finally {
			sending = false;
			if (waitingStatus) waitingStatus.textContent = '';
			waitingStatus = undefined;
		}
	}

	const views = [formView(), helpfulView(), errorView()];

	/** Loads the form and sets up every view for it. Resolves with whether it loaded. */
	async function loadForm(reload = false): Promise<boolean> {
		const settle = log('shared', reload ? 'session.form({ reload: true })' : 'session.form()');
		try {
			form = await session.form({ reload });
		} catch (error) {
			const code = error instanceof TellboxError ? error.code : 'network';
			settle(`TellboxError: ${code}`);
			if (reload) {
				// The next send tries again; until then the old form stays on screen.
				loadPending = true;
				if (loadFailedStatus) loadFailedStatus.textContent = '';
				loadFailedStatus = activeStatus ?? views[0].status;
				showStatus(loadFailedStatus, `${text.loadFailed} ${errorText(code)}`, 'failed');
			} else {
				// Every example needs the form, so each one says why its controls stay disabled.
				for (const view of views) showStatus(view.status, `${text.loadFailed} Reload the page to try again.`, 'failed');
			}
			return false;
		}
		loadPending = false;
		settle(`${form.categories.length} categories, revision ${form.revision}`);
		if (loadFailedStatus) loadFailedStatus.textContent = '';
		loadFailedStatus = undefined;
		if (!reload) showStatus(views[0].status, '', 'ready');
		for (const view of views) view.setup(form);
		if (reload && challengeMounted) {
			challengeMounted = undefined;
			void mountChallenge().catch(() => {});
		}
		return true;
	}

	function button(label: string, onClick: () => void, ariaLabel?: string): HTMLButtonElement {
		const element = document.createElement('button');
		element.type = 'button';
		element.textContent = label;
		if (ariaLabel) element.setAttribute('aria-label', ariaLabel);
		element.addEventListener('click', onClick);
		return element;
	}

	function formView(): View {
		const panel = root.querySelector<HTMLElement>('[data-view="form"]')!;
		const categories = panel.querySelector<HTMLElement>('[data-categories]')!;
		const rating = panel.querySelector<HTMLElement>('[data-rating]')!;
		const message = panel.querySelector<HTMLTextAreaElement>('textarea[data-message]')!;
		const messageLabel = panel.querySelector<HTMLElement>('[data-message-label]')!;
		const contact = panel.querySelector<HTMLElement>('[data-contact]')!;
		const contactInput = contact.querySelector('input')!;
		const formElement = panel.querySelector<HTMLFormElement>('form[data-form]')!;
		const sendButton = panel.querySelector<HTMLButtonElement>('[data-send]')!;
		const view: View = { id: 'form', setup, status: panel.querySelector<HTMLElement>('[data-status]')! };
		let draft: Draft | undefined;
		// Created once per form; `render` only updates them, so a pressed button keeps keyboard focus.
		let categoryButtons: { id: string; element: HTMLButtonElement }[] = [];
		let ratingButtons: { pressed: () => boolean; element: HTMLButtonElement }[] = [];

		function setup(loaded: PublicForm) {
			// Browsers can restore field contents on reload or back navigation without an input event.
			draft = applyCategory(loaded, {
				...draft,
				category: draft?.category ?? loaded.defaultCategory,
				message: message.value || undefined,
				contact: contactInput.value || undefined,
			}, draft?.category);
			categoryButtons = loaded.categories.map(category => ({
				id: category.id,
				element: button(category.label?.[lang] ?? text.categories[category.id] ?? category.id, () => {
					draft = logApply('form', draft!, category.id);
					render();
				}),
			}));
			categories.replaceChildren(...categoryButtons.map(item => item.element));
			const kind = loaded.rating?.kind;
			ratingButtons = kind === 'thumbs'
				? (['up', 'down'] as const).map(value => ({
					pressed: () => draft?.rating?.kind === 'thumbs' && draft.rating.value === value,
					element: button(value === 'up' ? '👍' : '👎', () => {
						draft = { ...draft!, rating: { kind: 'thumbs', value } };
						render();
					}, value === 'up' ? text.thumbsUp : text.thumbsDown),
				}))
				: kind === 'stars'
					? ([1, 2, 3, 4, 5] as const).map(value => ({
						pressed: () => draft?.rating?.kind === 'stars' && draft.rating.value >= value,
						element: button('★', () => {
							draft = { ...draft!, rating: { kind: 'stars', value } };
							render();
						}, text.star.replace('{n}', String(value))),
					}))
					: [];
			rating.replaceChildren(...ratingButtons.map(item => item.element));
			render();
		}

		function render() {
			if (!form || !draft) return;
			for (const item of categoryButtons) item.element.setAttribute('aria-pressed', String(item.id === draft.category));
			rating.hidden = !form.rating?.categories.includes(draft.category);
			for (const item of ratingButtons) item.element.setAttribute('aria-pressed', String(item.pressed()));
			const required = form.categories.find(category => category.id === draft!.category)?.requiresText;
			messageLabel.textContent = required ? text.message : text.messageOptional;
			message.required = Boolean(required);
			contact.hidden = !form.contact;
		}

		message.addEventListener('input', () => { if (draft) draft = { ...draft, message: message.value }; });
		contactInput.addEventListener('input', () => { if (draft) draft = { ...draft, contact: contactInput.value || undefined }; });
		formElement.addEventListener('submit', async event => {
			event.preventDefault();
			if (!draft || sendButton.disabled) return;
			// Disabled from here, so a second click can't send twice while the form reloads. Disabling
			// a focused button drops focus to the page, so it gets focus back afterwards.
			const hadFocus = document.activeElement === sendButton;
			sendButton.disabled = true;
			try {
				if (await send(view, draft, { demo: 'core' })) {
					draft = { category: draft.category };
					message.value = '';
					contactInput.value = '';
					render();
				}
			} finally {
				sendButton.disabled = false;
				if (hadFocus) sendButton.focus();
			}
		});
		return view;
	}

	function helpfulView(): View {
		const panel = root.querySelector<HTMLElement>('[data-view="helpful"]')!;
		const thumbs = [...panel.querySelectorAll<HTMLButtonElement>('[data-thumb]')];
		const more = panel.querySelector<HTMLElement>('[data-more]')!;
		const comment = panel.querySelector<HTMLInputElement>('input[data-comment]')!;
		const formElement = panel.querySelector<HTMLFormElement>('form[data-helpful-form]')!;
		const view: View = { id: 'helpful', setup, status: panel.querySelector<HTMLElement>('[data-status]')! };
		let category: string | undefined;
		let draft: Draft | undefined;

		function setup(loaded: PublicForm) {
			// The first category that takes a thumbs rating; the example site uses `general`.
			category = loaded.rating?.kind === 'thumbs' ? loaded.rating.categories[0] : undefined;
			for (const thumb of thumbs) thumb.disabled = !category;
			if (!category) showStatus(view.status, 'This demo site has no thumbs rating.', 'ready');
			else if (draft) draft = applyCategory(loaded, draft, category);
		}

		for (const thumb of thumbs) {
			thumb.addEventListener('click', () => {
				if (!form || !category) return;
				const value = thumb.dataset.thumb as 'up' | 'down';
				draft = logApply('helpful', { category, rating: { kind: 'thumbs', value }, message: comment.value || undefined }, category);
				for (const other of thumbs) other.setAttribute('aria-pressed', String(other === thumb));
				more.hidden = false;
				view.status.textContent = '';
			});
		}
		comment.addEventListener('input', () => { if (draft) draft = { ...draft, message: comment.value || undefined }; });
		formElement.addEventListener('submit', async event => {
			event.preventDefault();
			if (!draft) return;
			if (await send(view, draft, { demo: 'core-helpful' })) {
				draft = undefined;
				comment.value = '';
				// The Send button is about to be hidden; keep keyboard focus in the example.
				thumbs.find(thumb => thumb.getAttribute('aria-pressed') === 'true')?.focus();
				more.hidden = true;
				for (const thumb of thumbs) thumb.setAttribute('aria-pressed', 'false');
			}
		});
		return view;
	}

	function errorView(): View {
		const panel = root.querySelector<HTMLElement>('[data-view="error"]')!;
		const report = panel.querySelector<HTMLButtonElement>('[data-report]')!;
		const formElement = panel.querySelector<HTMLFormElement>('form[data-error-form]')!;
		const message = formElement.querySelector<HTMLTextAreaElement>('textarea[data-message]')!;
		const system = formElement.querySelector<HTMLElement>('[data-system]')!;
		const includeSystem = system.querySelector<HTMLInputElement>('input[data-include-system]')!;
		const preview = system.querySelector<HTMLDetailsElement>('details[data-system-preview]')!;
		const reportLabel = report.textContent;
		const view: View = { id: 'error', setup, status: panel.querySelector<HTMLElement>('[data-status]')! };
		let category = '';
		let draft: Draft | undefined;

		function setup(loaded: PublicForm) {
			category = loaded.categories.find(item => item.id === 'bug')?.id ?? loaded.defaultCategory;
			system.hidden = !loaded.systemInfo?.categories.includes(category);
			report.disabled = false;
			if (draft) draft = applyCategory(loaded, draft, category);
		}

		function setOpen(open: boolean) {
			formElement.hidden = !open;
			report.textContent = open ? 'Hide report form' : reportLabel;
		}

		report.addEventListener('click', () => {
			if (!form) return;
			const open = formElement.hidden !== false;
			setOpen(open);
			if (open && !draft) {
				draft = logApply('error', {
					category,
					message: message.value || undefined,
					includeSystem: includeSystem.checked || undefined,
				}, category);
			}
			view.status.textContent = '';
		});
		preview.addEventListener('toggle', () => {
			if (preview.open) preview.querySelector('pre')!.textContent = JSON.stringify(collectSystemInfo(), null, 2);
		});
		message.addEventListener('input', () => { if (draft) draft = { ...draft, message: message.value }; });
		includeSystem.addEventListener('change', () => { if (draft) draft = { ...draft, includeSystem: includeSystem.checked || undefined }; });
		formElement.addEventListener('submit', async event => {
			event.preventDefault();
			if (!draft) return;
			if (await send(view, draft, { demo: 'core-error', error: 'settings_save_failed' })) {
				draft = undefined;
				message.value = '';
				includeSystem.checked = false;
				preview.open = false;
				// The Send button is about to be hidden; keep keyboard focus in the example.
				report.focus();
				setOpen(false);
			}
		});
		return view;
	}

	mountTabs(root);
	root.dataset.tab = root.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!.dataset.tab;
	for (const view of views) showStatus(view.status, '', 'loading');
	views[0].status.textContent = text.loading;
	void loadForm();
}

/** Tabs with arrow-key navigation, as in the WAI-ARIA tabs pattern. */
function mountTabs(root: HTMLElement) {
	const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
	function select(tab: HTMLButtonElement, focus: boolean) {
		for (const item of tabs) {
			const selected = item === tab;
			item.setAttribute('aria-selected', String(selected));
			item.tabIndex = selected ? 0 : -1;
			root.querySelector<HTMLElement>(`#${item.getAttribute('aria-controls')}`)!.hidden = !selected;
		}
		root.dataset.tab = tab.dataset.tab;
		if (focus) tab.focus();
	}
	for (const [index, tab] of tabs.entries()) {
		tab.addEventListener('click', () => select(tab, false));
		tab.addEventListener('keydown', event => {
			const next = ({ ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 } as Record<string, number>)[event.key];
			if (next === undefined) return;
			event.preventDefault();
			select(tabs[(next + tabs.length) % tabs.length], true);
		});
	}
}
