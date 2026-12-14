import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';
import { applyCategory, checkDraft, createSession, type Draft, type Envelope, type PublicForm, type Session, type Turnstile } from '../src/index.ts';

const endpoint = 'https://feedback.example.org';
const form: PublicForm = {
	siteId: 'example',
	revision: 1,
	categories: [{ id: 'bug', requiresText: true }, { id: 'general', requiresText: false }],
	defaultCategory: 'bug',
	rating: { kind: 'thumbs', categories: ['general'] },
	contact: true,
	pageUrl: 'path',
	systemInfo: { categories: ['bug'] },
	turnstileSiteKey: 'example-key',
};
const draft: Draft = { category: 'bug', message: 'Example feedback' };

let session: Session;
let fetch: MockInstance<typeof globalThis.fetch>;
let challenge: Parameters<Turnstile['render']>[1];
let nextToken: () => void;
let render: Mock<Turnstile['render']>;
const reset = vi.fn<Turnstile['reset']>();
const remove = vi.fn<Turnstile['remove']>();
const onVerificationError = vi.fn();

beforeEach(() => {
	let token = 0;
	nextToken = () => challenge.callback('token-' + ++token);
	render = vi.fn((_container, options) => {
		challenge = options;
		nextToken();
		return 'widget-id';
	});
	reset.mockImplementation(() => nextToken());
	window.turnstile = { render, reset, remove };
	fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(form));
	session = createSession({ endpoint, site: 'example', onVerificationError });
});

afterEach(() => {
	session.destroy();
	delete window.turnstile;
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

function requests(): Envelope[] {
	return fetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));
}

describe('createSession', () => {
	it('shares concurrent form loads, caches successes, and fetches again on reload', async () => {
		const first = session.form();
		expect(session.form()).toBe(first);
		await expect(first).resolves.toEqual(form);
		await expect(session.form()).resolves.toEqual(form);
		expect(fetch).toHaveBeenCalledTimes(1);

		fetch.mockResolvedValueOnce(Response.json({ ...form, revision: 2 }));
		await expect(session.form({ reload: true })).resolves.toMatchObject({ revision: 2 });
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('lets the caller retry a failed form load', async () => {
		fetch.mockReset().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json(form));
		await expect(session.form()).rejects.toMatchObject({ code: 'network' });
		await expect(session.form()).resolves.toEqual(form);
	});

	it('reuses the challenge until the container or site key changes', async () => {
		const first = document.createElement('div');
		const second = document.createElement('div');
		await session.mountChallenge(first);
		await session.mountChallenge(first);
		expect(render).toHaveBeenCalledTimes(1);
		await session.mountChallenge(second);
		expect(remove).toHaveBeenCalledWith('widget-id');
		expect(render).toHaveBeenLastCalledWith(second, expect.objectContaining({ sitekey: 'example-key' }));

		fetch.mockResolvedValueOnce(Response.json({ ...form, turnstileSiteKey: 'new-key' }));
		await session.form({ reload: true });
		await session.mountChallenge(second);
		expect(remove).toHaveBeenCalledTimes(2);
		expect(render).toHaveBeenLastCalledWith(second, expect.objectContaining({ sitekey: 'new-key' }));
	});

	it('rejects invalid drafts before preparing or sending and needs a challenge container', async () => {
		await session.form();
		fetch.mockClear();
		const context = vi.fn();
		await expect(session.submit({ category: 'bug', message: '   ' }, { context })).rejects.toMatchObject({ code: 'message_required' });
		await expect(session.submit({ category: 'general' }, { context })).rejects.toMatchObject({ code: 'empty' });
		expect(context).not.toHaveBeenCalled();
		await expect(session.submit(draft)).rejects.toMatchObject({ code: 'verification_unavailable' });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('captures context once per envelope and resets Turnstile after every send', async () => {
		await session.mountChallenge(document.createElement('div'));
		const context = vi.fn(() => ({ route: '/first' }));
		fetch.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce(Response.json({ id: 'receipt' }, { status: 201 }));
		await expect(session.submit(draft, { context })).rejects.toMatchObject({ code: 'network' });
		expect(reset).toHaveBeenCalledTimes(1);
		await expect(session.submit({ ...draft, context: { ignored: 'change' } }, { context })).rejects.toMatchObject({ code: 'network' });
		expect(reset).toHaveBeenCalledTimes(2);
		expect(context).toHaveBeenCalledTimes(1);
		await expect(session.submit({ ...draft, message: 'Edited' }, { context })).resolves.toEqual({ id: 'receipt' });
		expect(reset).toHaveBeenCalledTimes(3);
		expect(context).toHaveBeenCalledTimes(2);

		const [first, retry, edited] = requests();
		expect(retry).toEqual({ ...first, turnstileToken: retry.turnstileToken });
		expect(retry.turnstileToken).not.toBe(first.turnstileToken);
		expect(edited.requestId).not.toBe(first.requestId);
		expect(edited.context).toEqual({ route: '/first' });
	});

	it('discards the envelope and cached form after form_changed', async () => {
		await session.mountChallenge(document.createElement('div'));
		fetch.mockResolvedValueOnce(Response.json({ error: 'form_changed' }, { status: 409 }))
			.mockResolvedValueOnce(Response.json({ ...form, revision: 2 }))
			.mockResolvedValueOnce(Response.json({ id: 'receipt' }, { status: 201 }));
		await expect(session.submit(draft)).rejects.toMatchObject({ code: 'form_changed', status: 409 });
		await expect(session.form()).resolves.toMatchObject({ revision: 2 });
		await expect(session.submit(draft)).resolves.toEqual({ id: 'receipt' });
		const [first, retry] = requests();
		expect(retry.requestId).not.toBe(first.requestId);
		expect(retry.formRevision).toBe(2);
	});

	it('rejects a send waiting for verification when the session is destroyed', async () => {
		await session.mountChallenge(document.createElement('div'));
		challenge['error-callback']();
		expect(onVerificationError).toHaveBeenCalledTimes(1);
		reset.mockImplementationOnce(() => {});
		const submission = session.submit(draft);
		const rejected = expect(submission).rejects.toMatchObject({ code: 'verification_unavailable' });
		await vi.waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
		session.destroy();
		await rejected;
		expect(requests()).toHaveLength(0);
		expect(remove).toHaveBeenCalledWith('widget-id');
	});
});

it('drops answers the selected category does not accept without mutating the draft', () => {
	const rated: Draft = { category: 'general', rating: { kind: 'thumbs', value: 'up' }, includeSystem: true };
	expect(applyCategory(form, rated, 'unknown')).toEqual({ category: 'bug', includeSystem: true });
	expect(applyCategory(form, rated, 'general')).toEqual({ category: 'general', rating: rated.rating });
	expect(applyCategory({ ...form, rating: { kind: 'stars', categories: ['general'] } }, rated, 'general')).toEqual({ category: 'general' });
	expect(rated).toHaveProperty('includeSystem', true);
});

it('checks trimmed messages and rating-only drafts against the form', () => {
	const rating = { kind: 'thumbs', value: 'up' } as const;
	expect(checkDraft(form, { category: 'bug', message: ' ', rating })).toBe('message_required');
	expect(checkDraft(form, { category: 'general', message: ' ' })).toBe('empty');
	expect(checkDraft(form, { category: 'general', rating })).toBeUndefined();
	expect(checkDraft(form, draft)).toBeUndefined();
});
