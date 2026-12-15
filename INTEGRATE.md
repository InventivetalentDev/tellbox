# Add tellbox to a site

These instructions are for an AI coding agent that adds a tellbox feedback form to an existing site. The goal is a form that looks and behaves like the rest of the site, and still leaves visitors a way to reach the team when it can't load.

You need a deployed tellbox Worker. If the person you work for doesn't have one yet, follow [SETUP.md](https://tellbox.dev/setup.md) first.

The latest version of this file is at `https://tellbox.dev/integrate.md`. Each tellbox Worker also serves the version that matches its code at `/v1/integrate.md`.

## Ask first

Ask the human these questions in one message before you change code:

1. The Worker's URL and the site ID from its `SITES` config.
2. Where visitors should find feedback, such as the footer, a help menu or error pages, and which category each place should open.
3. The site's current feedback channel: a contact page, an email address or an issue tracker. It stays as the fallback.
4. The privacy policy URL, and whether its text needs to cover tellbox. [What tellbox stores](https://tellbox.dev/docs/what-tellbox-stores.md) lists what to cover.
5. Which context fields to attach to each submission, such as the app version or the current route. Context holds at most 10 string values of up to 200 characters, and keys may use only letters, digits, `_` and `-`, up to 32 characters. Other keys are dropped. Don't attach personal data unless the human asks for it.

## 1. Read the site

Find out the following before you choose an approach, and tell the human what you found:

- **Framework and rendering:** static HTML, server-rendered, a single-page app, or islands. Note where code runs only in the browser.
- **Components:** the UI library, and its dialog or modal, button, text area, toggle or radio group, and text field.
- **Design tokens:** CSS custom properties, a Tailwind config or theme files. Note the light and dark variants.
- **Translations:** the i18n library and the site's languages.
- **Content Security Policy:** response headers, `<meta http-equiv>` tags or framework config.
- **Turnstile:** whether the site already loads `challenges.cloudflare.com/turnstile/v0/api.js`.
- **Feedback links:** where the current feedback link or contact link appears.

## 2. Choose the widget or `@tellbox/core`

Prefer the site's own components with `@tellbox/core`. The result matches the site exactly, and uses the site's translations.

| Use | When |
|---|---|
| `@tellbox/core` with the site's components | The site has a component library or design system, needs languages other than English and German, or has a Content Security Policy without `'unsafe-inline'` in `style-src`. |
| The drop-in widget | The site is plain HTML with few components, or the human wants the smallest change. Theme it with the site's tokens. |

The widget adds a `<style>` element inside its Shadow DOM. Under a Content Security Policy, it therefore needs `'unsafe-inline'` in `style-src`.

## 3. Place the trigger

Keep the existing feedback link, and open tellbox from it with JavaScript. Visitors without JavaScript, or on a page where tellbox fails to load, still reach the team through the link.

1. Render the trigger as a normal link to the current feedback channel, styled with the site's link or button styles.
2. On click, prevent the default navigation and open the tellbox dialog.
3. Give each trigger the category it should open, such as `bug` on an error page.

With the widget (under a Content Security Policy, move the inline script into a file or give it a nonce):

```html
<a href="/contact" data-feedback="bug">Report a bug</a>
<script>
  document.addEventListener('click', event => {
    const link = event.target.closest('[data-feedback]');
    if (!link || !window.Tellbox) return;
    event.preventDefault();
    Tellbox.open({ category: link.dataset.feedback });
  });
</script>
```

## 4. Build the form with `@tellbox/core`

Install `@tellbox/core` from npm. Follow these rules. Each one prevents a problem seen in real integrations.

- **Load the client on first open.** Import `@tellbox/core` dynamically when the visitor first opens the dialog. Pages stay as light as before, and nothing runs during server rendering.
- **Create one session per page,** and reuse it each time the dialog opens.
- **Keep the dialog content mounted while it's closed.** Hide the dialog instead of removing it from the DOM. `mountChallenge` renders a new Turnstile challenge whenever it gets a different container element, and a removed container loses its challenge. If the component library unmounts closed dialogs, use its option to keep the content mounted. When the dialog stays in the DOM, set `aria-modal="true"` only while it's open.
- **Mount the challenge when the visitor starts.** Call `mountChallenge` on the first focus inside the form, not on page load, and again just before each send. `submit` re-renders the challenge in the last container you passed to `mountChallenge`, but never mounts one itself: without that call, every send fails with `verification_unavailable`.
- **Map errors to text.** Look up `error.code` in `strings.<lang>.errors`, and show `errors.generic` for any other code. If your `context` callback throws, show the generic message: the error didn't come from the server.
- **Offer the fallback link on failure.** When the form can't load, or Turnstile is blocked (`verification_unavailable`), show the message together with the existing feedback link.
- **Handle `form_changed`.** Reload the form with `session.form({ reload: true })`, apply the category again, mount the challenge again, and keep the visitor's text. Then ask them to send again.
- **Keep the draft until it's sent, and send one at a time.** A retry with an unchanged draft reuses its request ID, so the Worker doesn't store it twice. Ignore a second send while one is running: it would get a new request ID after the first one succeeds.
- **Reuse an existing Turnstile script.** `@tellbox/core` loads Turnstile's `api.js` unless `window.turnstile` exists. If the site loads Turnstile itself, wait until `window.turnstile` is defined before you call `mountChallenge`, or the page loads `api.js` twice. Don't give the tellbox container the `cf-turnstile` class: Turnstile's automatic rendering would render a second challenge into it.

This controller applies those rules without a framework. Connect its callbacks to your components:

```ts
import type { Draft, PublicForm, Session } from '@tellbox/core';

type Core = typeof import('@tellbox/core');

export type FeedbackOptions = {
  endpoint: string;
  site: string;
  lang: 'en' | 'de';
  /** The Turnstile container. It must stay in the DOM while the dialog is closed. */
  challenge: HTMLElement;
  /** Render the form's controls from the form settings and the draft. */
  render: (form: PublicForm, draft: Draft) => void;
  /** Show a status message. `offerFallback` asks you to show the site's feedback link with it. */
  status: (message: string, offerFallback: boolean) => void;
  /** Text for a failed load, from the site's own translations. */
  loadFailed: string;
  /** Error messages by code, from the site's translations. Defaults to tellbox's built-in text for `lang`. */
  errors?: Record<string, string> & { generic: string };
  context?: () => Record<string, string>;
};

export function createFeedback(options: FeedbackOptions) {
  let core: Core | undefined;
  let session: Session | undefined;
  let form: PublicForm | undefined;
  let draft: Draft | undefined;
  let sending = false;

  function message(code: string): string {
    const errors = options.errors ?? core!.strings[options.lang].errors;
    return Object.hasOwn(errors, code) ? errors[code] : errors.generic;
  }

  function startVerification() {
    session?.mountChallenge(options.challenge).catch(() => {
      options.status(message('verification_unavailable'), true);
    });
  }

  return {
    /** Call on every open. The first call loads the client and the form. */
    async open(category?: string) {
      try {
        core ??= await import('@tellbox/core');
        session ??= core.createSession({
          endpoint: options.endpoint,
          site: options.site,
          lang: options.lang,
          onVerificationError: () => options.status(message('verification_failed'), false),
        });
        form ??= await session.form();
      } catch {
        options.status(options.loadFailed, true);
        return;
      }
      draft = core.applyCategory(form, draft ?? { category: form.defaultCategory }, category ?? draft?.category);
      options.render(form, draft);
    },

    /** Call on the first focus inside the form. */
    startVerification,

    /** Call when the visitor picks a category. */
    selectCategory(category: string) {
      if (!core || !form || !draft) return;
      draft = core.applyCategory(form, draft, category);
      options.render(form, draft);
    },

    /** Call when the visitor edits the message, rating, email or system info opt-in. */
    update(change: Omit<Partial<Draft>, 'category'>) {
      if (draft) draft = { ...draft, ...change };
    },

    /** Resolves with the submission's reference ID, or undefined when it wasn't sent. */
    async send(): Promise<string | undefined> {
      if (sending || !core || !session || !form || !draft) return;
      const problem = core.checkDraft(form, draft);
      if (problem) {
        options.status(message(problem), false);
        return;
      }
      sending = true;
      let readingContext = false;
      try {
        // `submit` only re-renders a challenge that `mountChallenge` already placed.
        await session.mountChallenge(options.challenge);
        const { id } = await session.submit(draft, {
          context: () => {
            readingContext = true;
            const context = options.context?.();
            readingContext = false;
            return context;
          },
        });
        draft = { category: draft.category };
        options.render(form, draft);
        return id;
      } catch (error) {
        const code = !readingContext && error instanceof core.TellboxError ? error.code : 'generic';
        if (code === 'form_changed') {
          try {
            form = await session.form({ reload: true });
          } catch {
            // The session dropped the old form too; the next open loads it again.
            form = undefined;
            options.status(options.loadFailed, true);
            return;
          }
          draft = core.applyCategory(form, draft, draft.category);
          options.render(form, draft);
          startVerification();
        }
        options.status(message(code), code === 'verification_unavailable');
      } finally {
        sending = false;
      }
    },
  };
}
```

In the dialog itself:

- Render categories, the rating, the message, the optional email field and the system info opt-in from `form`. Show a field only when the form enables it for the selected category, as `applyCategory` does.
- Use `strings.<lang>.categories` for the built-in category IDs (`bug`, `feature`, `general`), and the category's `label` for other IDs.
- Put the status message in an element with `role="status"`.
- Disable the Send button while `send()` runs. The controller also ignores a second call until the first one finishes. If disabling it moves focus out of the dialog, move focus back to the button afterwards.
- After a successful send, show the reference ID and a button that closes the dialog.
- Put a small, muted `strings.<lang>.poweredBy` link to `https://tellbox.dev` in the row with the Send button, on the side away from it, unless the site owner doesn't want it. Don't give it a row of its own.

## 5. Use the drop-in widget

1. Load the script with the site ID, the page language and the privacy policy:

   ```html
   <script src="https://feedback.example.org/v1/widget.js" data-site="my-site"
     data-lang="en" data-privacy-url="/privacy" defer></script>
   ```

   For a language other than English or German, leave out `data-site` and call `Tellbox.init()` after the script loads, as in step 6. With `data-site`, the widget initializes itself, and a later `Tellbox.init()` call ignores its options.

2. Map the site's tokens to the widget's [CSS custom properties](https://tellbox.dev/docs/add-the-widget-to-a-page.md) on `tellbox-widget`, for light and dark mode. Set `--tellbox-accent-fg` to a color that's readable on `--tellbox-accent`. The privacy link also uses the accent color, so check that the accent is readable on `--tellbox-bg`.
3. Open it from the triggers, as in step 3.

The widget loads Turnstile on the first open, not on page load.

## 6. Translations

tellbox has built-in English and German text. `strings.en` and `strings.de` hold the form text and one message per error code.

- For another language with the widget, load the script without `data-site` and pass `translations` to `Tellbox.init()`, including `translations.errors` and `translations.categories`. The widget resolves other languages to English. For each category it shows the English `label` from `SITES` first, then `translations.categories`, then the built-in name. So name every category in `translations.categories`, and leave `label.en` out of that site's `SITES` entry.
- With `@tellbox/core`, add the error messages to the site's own translations and pass them as the controller's `errors` option, with the same keys: `network`, `rate_limited`, `verification_failed`, `verification_unavailable`, `form_changed`, `message_required`, `empty`, `too_large` and `generic`. Show `generic` for any other code.
- The `lang` option of `createSession` sets the Turnstile challenge's language and accepts only `en` or `de`.
- With `@tellbox/core`, labels for custom categories can come from the `label` field in `SITES`, keyed by language.

## 7. Content Security Policy

If the site sends a Content Security Policy, add:

| Directive | Value | Needed for |
|---|---|---|
| `script-src` | `https://challenges.cloudflare.com` | Turnstile. |
| `frame-src` | `https://challenges.cloudflare.com` | Turnstile. |
| `connect-src` | The Worker's origin | Loading the form and sending feedback. |
| `script-src` | The Worker's origin | The widget only. |
| `style-src` | `'unsafe-inline'` | The widget only. |

## 8. Check the site config

The site's entry in the Worker's `SITES` config must match the integration. The [field reference](https://tellbox.dev/docs/configure-a-site.md) explains each field. If you can't edit the Worker's config, write the changes down for the human.

- `allowedOrigins` lists every origin the form runs on, such as production and staging. Origins must match exactly, including the port.
- The Turnstile widget's hostnames in the Cloudflare dashboard cover the same hostnames. For local development, use a local tellbox Worker with Turnstile's test keys, as in the acceptance checks.
- `categories` include every category a trigger opens.
- `revision` goes up by one whenever the form changes.
- `pageUrl` is `path` if the site's URLs carry tokens or personal data in the query string.

## 9. Acceptance checks

Test against a local tellbox Worker (see [Develop locally](https://tellbox.dev/docs/develop-locally.md)). Its site entry for the local dev origin uses Turnstile's test site key `1x00000000000000000000AA`, and `apps/worker/.dev.vars` holds the test secret `1x0000000000000000000000000000000AA`. Test keys let every request pass, so never put them in a deployed Worker's config. Report each result to the human.

1. **Keyboard and focus:** Tab to the trigger and press Enter. Focus moves into the dialog and stays inside it. Category and rating buttons keep focus when pressed and show their pressed state. Escape closes the dialog, and focus returns to the trigger.
2. **Turnstile survives close and reopen:** open the dialog, start typing, close it, open it again and send. The page has one Turnstile iframe and one request for `api.js`.
3. **Errors:** in the local Worker's `.dev.vars` only, set `TURNSTILE_SECRET` to the failing test secret `2x0000000000000000000000000000000AA`, restart it and send: the verification message appears. Block `challenges.cloudflare.com` in the browser: the unavailable message appears with the fallback link. Stop the Worker and open the dialog on a fresh page: the load message appears with the fallback link. Send an empty message in a category that requires text: the form asks for a message without a request.
4. **`form_changed`:** open the dialog and type a message. Raise `revision` in the local Worker's `SITES` config, then send. The form-changed message appears, the form reloads with the message kept, and the second send succeeds.
5. **Server rendering and hydration:** the production build passes. The server-rendered HTML contains the trigger as a working link. The browser console shows no hydration warnings or errors. Before the first open, the page makes no requests to `challenges.cloudflare.com`. With `@tellbox/core`, it makes no requests to the Worker either; the widget loads `widget.js` from it.
6. **Look:** the dialog matches the site in light and dark mode, and all text meets the site's contrast requirements.
7. **Delivery:** a real send shows a reference ID, and the submission reaches the site's targets.
