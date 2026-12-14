import { cleanContext, createClient, loadTurnstile, TellboxError } from './core.ts';
import type { Draft, Prepared, PublicForm, Turnstile } from './core.ts';

export type SessionOptions = {
	endpoint: string;
	site: string;
	/** Language and theme of the Turnstile challenge. */
	lang?: 'en' | 'de';
	theme?: 'light' | 'dark' | 'auto';
	/** Turnstile reported an error while no send was waiting for a token. */
	onVerificationError?: () => void;
};

export type Session = {
	form(options?: { reload?: boolean }): Promise<PublicForm>;
	mountChallenge(container: HTMLElement): Promise<void>;
	submit(draft: Draft, options?: { context?: () => Record<string, unknown> | undefined }): Promise<{ id: string }>;
	destroy(): void;
};

export function createSession(options: SessionOptions): Session {
	const client = createClient(options);
	let loadedForm: PublicForm | undefined;
	let loading: Promise<PublicForm> | undefined;
	let pending: Prepared | undefined;
	let pendingKey: string | undefined;
	let turnstile: Turnstile | undefined;
	let target: HTMLElement | undefined;
	let siteKey: string | undefined;
	let challengeId: string | undefined;
	let token: string | false | undefined;
	let tokenWaiter: { resolve: (token: string) => void; reject: (error: TellboxError) => void } | undefined;
	let sending: Promise<unknown> = Promise.resolve();

	function form({ reload }: { reload?: boolean } = {}): Promise<PublicForm> {
		if (loading) return loading;
		if (loadedForm && !reload) return Promise.resolve(loadedForm);
		return loading = client.getForm().then(result => loadedForm = result).finally(() => { loading = undefined; });
	}

	function removeChallenge() {
		if (challengeId) turnstile!.remove(challengeId);
		challengeId = token = undefined;
	}

	function resetVerification() {
		token = undefined;
		if (challengeId) turnstile!.reset(challengeId);
	}

	async function mountChallenge(container: HTMLElement): Promise<void> {
		if (target !== container) removeChallenge();
		target = container;
		const config = await form();
		turnstile ??= await loadTurnstile();
		if (target !== container) return;
		const key = (loadedForm ?? config).turnstileSiteKey;
		if (siteKey !== key) removeChallenge();
		if (challengeId) return;
		siteKey = key;
		challengeId = turnstile.render(container, {
			sitekey: key, action: 'feedback', appearance: 'interaction-only', language: options.lang ?? 'en', theme: options.theme ?? 'auto',
			callback(value) {
				token = value;
				tokenWaiter?.resolve(value);
			},
			'error-callback'() {
				token = false;
				if (tokenWaiter) tokenWaiter.reject(new TellboxError('verification_failed'));
				else options.onVerificationError?.();
			},
			'expired-callback': resetVerification,
		});
	}

	return {
		form,
		mountChallenge,
		submit(draft, { context } = {}) {
			// Turnstile tokens are single-use, so sends take turns even if the UI submits twice.
			async function send() {
				const config = loadedForm;
				const code = config && checkDraft(config, draft);
				if (code || !config) throw new TellboxError(code ?? 'verification_unavailable');

				// Capture context and the page URL with the envelope so an unchanged retry keeps its request ID.
				const key = JSON.stringify({ ...draft, context: undefined, system: draft.includeSystem ? draft.system : undefined });
				if (!pending || pendingKey !== key) {
					pending = client.prepare(config, { ...draft, context: cleanContext(context?.()) });
					pendingKey = key;
				}
				try {
					if (target) await mountChallenge(target);
					if (!challengeId) throw new TellboxError('verification_unavailable');
					const value = token || await new Promise<string>((resolve, reject) => {
						tokenWaiter = { resolve, reject };
						if (token === false) resetVerification();
					});
					tokenWaiter = undefined;
					const { id } = await client.send(pending, value);
					pending = undefined;
					return { id };
				} catch (error) {
					const code = error instanceof TellboxError && error.code;
					if (code === 'form_changed') loadedForm = pending = undefined;
					if (code === 'request_id_conflict') pending = undefined;
					throw error;
				} finally {
					tokenWaiter = undefined;
					resetVerification();
				}
			}
			return sending = sending.then(send, send);
		},
		destroy() {
			tokenWaiter?.reject(new TellboxError('verification_unavailable'));
			removeChallenge();
			target = undefined;
		},
	};
}

export function applyCategory(form: PublicForm, draft: Draft, category?: string): Draft {
	const next = { ...draft, category: form.categories.find(item => item.id === category)?.id ?? form.defaultCategory };
	if (form.rating?.kind !== next.rating?.kind || !form.rating?.categories.includes(next.category)) delete next.rating;
	if (!form.systemInfo?.categories.includes(next.category)) delete next.includeSystem;
	return next;
}

export function checkDraft(form: PublicForm, draft: Draft): 'message_required' | 'empty' | undefined {
	if (draft.message?.trim()) return;
	if (form.categories.find(item => item.id === draft.category)?.requiresText) return 'message_required';
	return draft.rating ? undefined : 'empty';
}
