// The "Error report" tab's code. The site shows the part between `#region show` and `#endregion`;
// `yarn check:docs` type-checks the whole file against @tellbox/core.
import { applyCategory, collectSystemInfo, createSession } from '@tellbox/core';

const session = createSession({ endpoint: 'https://feedback.example.org', site: 'my-site' });
const challenge = document.querySelector<HTMLElement>('#challenge')!;
const form = await session.form();

// #region show
// Your app's error message gets a "Report this problem" link.
// The error code travels as context, so the report says what failed.
async function report(errorCode: string, whatHappened: string, includeSystem: boolean) {
  const draft = applyCategory(form, {
    category: 'bug',
    message: whatHappened,
    includeSystem,
  }, 'bug');
  await session.mountChallenge(challenge);
  return session.submit(draft, { context: () => ({ error: errorCode }) });
}

// Shows what "Include system information" would send, before the visitor ticks it.
function previewSystemInfo(): string {
  return JSON.stringify(collectSystemInfo(), null, 2);
}
// #endregion

export { previewSystemInfo, report };
