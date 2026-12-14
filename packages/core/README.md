# @tellbox/core

Headless client for a tellbox feedback server. It loads the site's form, runs the Turnstile check, and sends feedback with retries that never store a submission twice. You build the dialog from your own components.

## Install

```sh
npm install @tellbox/core
```

## Example

Put a container for the Turnstile challenge (`#feedback-challenge`) and a status element (`#feedback-status`) inside your dialog.

```ts
import { applyCategory, createSession, strings, TellboxError } from '@tellbox/core';

const lang = 'en';
const errors = strings[lang].errors;
const status = document.querySelector<HTMLElement>('#feedback-status')!;
const challenge = document.querySelector<HTMLElement>('#feedback-challenge')!;
const session = createSession({
  endpoint: 'https://feedback.tellbox.dev',
  site: 'my-site',
  lang,
  onVerificationError: () => { status.textContent = errors.verification_failed; },
});

let form = await session.form();
let draft = applyCategory(form, { category: form.defaultCategory });
await session.mountChallenge(challenge);

function selectCategory(category: string) {
  draft = applyCategory(form, draft, category);
}

async function send() {
  status.textContent = '';
  try {
    const { id } = await session.submit(draft);
    status.textContent = `${strings[lang].reference}: ${id}`;
  } catch (error) {
    const code = error instanceof TellboxError ? error.code : 'generic';
    status.textContent = Object.hasOwn(errors, code) ? errors[code] : errors.generic;
    if (code === 'form_changed') {
      form = await session.form({ reload: true });
      selectCategory(draft.category);
      await session.mountChallenge(challenge);
    }
  }
}
```

## API

| Export | What it does |
| --- | --- |
| `createSession(options)` | Creates a session for one site. `options`: `endpoint`, `site`, and optional `lang` (`en`, `de`), `theme` (`light`, `dark`, `auto`) and `onVerificationError`. |
| `session.form({ reload })` | Loads the site's form settings. Pass `reload: true` after a `form_changed` error. |
| `session.mountChallenge(element)` | Renders the Turnstile challenge into `element`. Call it again after each form load. |
| `session.submit(draft, { context })` | Sends the draft and resolves with the stored submission's `id`. Sending the same draft again reuses its request id, so a retry never creates a second submission. |
| `session.destroy()` | Removes the challenge. A send that is waiting for verification fails with `verification_unavailable`. |
| `applyCategory(form, draft, category?)` | Returns the draft with its category set (the form's default for an unknown id). Drops a rating or system-info opt-in that the category doesn't allow. |
| `checkDraft(form, draft)` | Returns `message_required` or `empty` when the draft can't be sent yet. |
| `collectSystemInfo()` | Reads viewport, screen, browser and OS details for a system-info preview. |
| `strings` | English and German UI text and error messages, keyed by error code. |
| `TellboxError` | Error class for failed requests. Its `code` matches a key in `strings.<lang>.errors`. |

## License

MIT
