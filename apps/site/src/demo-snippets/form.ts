// The "Feedback form" tab's code. The site shows the part between `#region show` and `#endregion`;
// `yarn check:docs` type-checks the whole file against @tellbox/core.
import { applyCategory, checkDraft, createSession, strings, TellboxError } from '@tellbox/core';

const session = createSession({ endpoint: 'https://feedback.example.org', site: 'my-site' });
const status = document.querySelector<HTMLElement>('#status')!;
const challenge = document.querySelector<HTMLElement>('#challenge')!;
const errors = strings.en.errors;

// #region show
const form = await session.form();
let draft = applyCategory(form, { category: form.defaultCategory });

// Your category buttons call this; your fields update `draft` as people type.
function selectCategory(id: string) {
  draft = applyCategory(form, draft, id);
}

// Your <form>'s submit handler.
async function send() {
  const problem = checkDraft(form, draft);
  if (problem) return (status.textContent = errors[problem]);
  try {
    await session.mountChallenge(challenge);
    const { id } = await session.submit(draft);
    status.textContent = `Sent. Reference: ${id}`;
  } catch (error) {
    const code = error instanceof TellboxError ? error.code : 'generic';
    status.textContent = Object.hasOwn(errors, code) ? errors[code] : errors.generic;
  }
}
// #endregion

export { selectCategory, send };
