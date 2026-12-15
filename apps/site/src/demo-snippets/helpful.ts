// The "Was this helpful?" tab's code. The site shows the part between `#region show` and `#endregion`;
// `yarn check:docs` type-checks the whole file against @tellbox/core.
import { applyCategory, createSession } from '@tellbox/core';

const session = createSession({ endpoint: 'https://feedback.example.org', site: 'my-site' });
const challenge = document.querySelector<HTMLElement>('#challenge')!;
const form = await session.form();

// #region show
// Your 👍 and 👎 buttons on a docs page. A rating alone is enough to send;
// the comment field appears after the first click.
async function rate(value: 'up' | 'down', comment?: string) {
  const draft = applyCategory(form, {
    category: 'general',
    rating: { kind: 'thumbs', value },
    message: comment,
  }, 'general');
  await session.mountChallenge(challenge);
  return session.submit(draft, { context: () => ({ page: location.pathname }) });
}
// #endregion

export { rate };
