# tellbox

tellbox is a self-hosted feedback widget. Visitors send bug reports, ideas and ratings from your site. A Cloudflare Worker stores each submission in D1 and forwards it to Discord, Slack, ntfy or your own webhook. Everything runs in your Cloudflare account.

- **Widget:** one script tag, about 7 KB gzipped. It needs no framework and renders in Shadow DOM.
- **Spam protection:** Cloudflare Turnstile plus a per-visitor rate limit. Most visitors never see a challenge.
- **Delivery:** retries with backoff, per-target category filters, and escaping so visitor text can't mention people or add formatting.
- **Viewer:** `/admin` lists and triages feedback behind Cloudflare Access.
- **MCP server:** `/mcp` lets AI agents list, read and close feedback.

Docs and a live demo: [tellbox.dev](https://tellbox.dev).

Using a coding agent? [SETUP.md](SETUP.md) tells it how to deploy tellbox, and [INTEGRATE.md](INTEGRATE.md) how to add the form to your site so it matches your design.

## How it works

```
your site ── widget.js ──► Worker ──► D1 (submissions, deliveries)
                             │
                             ├──► Discord / Slack / ntfy / webhook  (cron retries)
                             ├──► /admin  (people, behind Cloudflare Access)
                             └──► /mcp    (agents, behind Cloudflare Access)
```

The repo is a Yarn workspace with four packages:

| Path | What it is |
|---|---|
| `apps/worker` | The Cloudflare Worker: API, delivery, `/admin`, `/mcp`, D1 migrations. |
| `apps/site` | The tellbox.dev website. It builds its docs pages from this README. |
| `packages/core` | `@tellbox/core`, the headless client the widget uses. Use it to build your own form UI. |
| `packages/widget` | The browser widget. The Worker serves its build at `/v1/widget.js`. |

## Deploy

You need a Cloudflare account, Node.js and Yarn 4.

1. Install dependencies:

   ```sh
   yarn install
   ```

2. Create the D1 database. Copy the `database_id` from the output into `apps/worker/wrangler.jsonc`.

   ```sh
   cd apps/worker
   yarn wrangler d1 create tellbox --jurisdiction eu
   ```

3. Apply the migrations:

   ```sh
   yarn wrangler d1 migrations apply tellbox --remote
   ```

4. In the Cloudflare dashboard, create a Turnstile widget for your site's hostnames. Put its site key in your site config (next section). Store its secret:

   ```sh
   yarn wrangler secret put TURNSTILE_SECRET
   ```

5. Store each target URL as a secret, for example `yarn wrangler secret put DISCORD_WEBHOOK_URL`.

6. Replace the example in `SITES` in `wrangler.jsonc` with your sites. For the field reference, see [Configure a site](#configure-a-site).

7. Add a route or custom domain for the Worker in `wrangler.jsonc`, for example `feedback.tellbox.dev`. The config turns off `workers.dev` and preview URLs.

8. Build the widget and deploy, still in `apps/worker`:

   ```sh
   yarn deploy
   ```

A cron trigger runs every minute. It retries due deliveries and deletes submissions older than the site's `retentionDays`.

## Add the widget to a page

Load the script with your site ID. The endpoint defaults to the script's origin.

```html
<script src="https://feedback.tellbox.dev/v1/widget.js" data-site="my-site" defer></script>
<button type="button" onclick="Tellbox.open({ category: 'bug' })">Report a bug</button>
```

The widget has no launcher button of its own. Call `Tellbox.open()` from your own button or menu item.

Script attributes:

| Attribute | Meaning |
|---|---|
| `data-site` | Site ID from `SITES`. Required. |
| `data-endpoint` | Worker origin. Defaults to the script's origin. |
| `data-lang` | `en` or `de`. Defaults to the page's `lang` attribute, then the browser language. |
| `data-theme` | `light`, `dark` or `auto`. |
| `data-privacy-url` | Link shown under the form. |
| `data-branding` | `off` hides the "Powered by tellbox" link next to the Send button. |

To configure it in code instead, leave out `data-site` and call `Tellbox.init()`. Here `endpoint` is required:

```js
Tellbox.init({
  site: 'my-site',
  endpoint: 'https://feedback.tellbox.dev',
  privacyUrl: 'https://example.org/privacy',
  branding: false, // hides the "Powered by tellbox" link
  translations: { title: 'Tell us what you think' },
  // Extra fields stored with each submission: at most 10 string values.
  context: () => ({ plan: currentUser.plan, version: APP_VERSION }),
});

Tellbox.open({ category: 'feature', context: { screen: 'settings' } });
```

To match your site's look, set CSS custom properties on `tellbox-widget`:

| Property | Styles |
|---|---|
| `--tellbox-bg`, `--tellbox-fg` | Dialog background and text. |
| `--tellbox-muted` | Hints, the privacy line and the "Powered by tellbox" link. |
| `--tellbox-accent`, `--tellbox-accent-fg` | Send and Done buttons, selected choices, links and focus rings; text on the Send and Done buttons. |
| `--tellbox-border` | Dialog, field, choice and button borders. |
| `--tellbox-field-bg` | Message and email fields. |
| `--tellbox-radius`, `--tellbox-control-radius` | Corners of the dialog; of fields, choices and buttons. |
| `--tellbox-font` | The `font` shorthand for the dialog. |

For example:

```css
tellbox-widget {
  --tellbox-bg: #212121;
  --tellbox-fg: #fff;
  --tellbox-field-bg: #2a2a2a;
  --tellbox-accent: #64b5f6;
  --tellbox-accent-fg: #000;
  --tellbox-radius: 4px;
  --tellbox-control-radius: 4px;
}
```

## Use your own components

Use `@tellbox/core` to load the form, run Turnstile, and submit feedback from your own UI. Add a `#feedback-challenge` container and a `#feedback-status` status element inside the dialog.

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

Render your controls from `form` and `draft`. Call `selectCategory` on category changes, update the draft as visitors edit it, and call `send` on submission. To retry, call `submit` again with the same draft so it keeps the request ID. On `form_changed`, reload the form and render it again from the updated configuration and draft.

## Configure a site

`SITES` is a JSON array in the `vars` of `wrangler.jsonc`. The Worker validates it on the first request. An invalid entry makes every API request answer 500 and logs which field is wrong. Cloudflare limits each var to 5 KB.

| Field | Meaning |
|---|---|
| `id` | Lowercase letters, digits and dashes, up to 64 characters. |
| `revision` | Positive integer. Increase it when you change the form. A widget that still has the older form gets `form_changed` when sending; it reloads the form, keeps the draft and asks the visitor to send again. |
| `allowedOrigins` | Origins that may submit, such as `https://example.org`. |
| `categories` | `{ "id", "requiresText", "label"? }` entries. `label` maps a language to text. |
| `defaultCategory` | One of the category IDs. |
| `rating` | `{ "kind": "thumbs" \| "stars", "categories": [...] }`, or `null`. |
| `contact` | `true` shows an optional email field. |
| `pageUrl` | `full`, `path` (origin and path only) or `off`. |
| `redactPaths` | Optional, up to 20 path patterns such as `/invite/*`, for paths that contain tokens. Before the page URL is stored, each path segment matched by a `*` becomes `*`. A pattern matches the start of the path, and each `*` matches one non-empty segment. Matching is case-sensitive and compares segments as they appear in the URL, percent-encoded. It applies to new submissions only, and in `full` mode the query string is kept. |
| `systemInfo` | `{ "categories": [...] }` offers an opt-in system snapshot for those categories, or `null`. |
| `retentionDays` | Days to keep submissions. |
| `turnstile` | `{ "siteKey", "secret" }`. `secret` is the name of the secret, not its value. |
| `targets` | Where to send submissions. See below. |

### Targets

Each target needs a unique `id` and names its secrets by name. The values live in Worker secrets.

| `type` | Fields | Notes |
|---|---|---|
| `discord` | `urlSecret` | Discord webhook URL. Sends an embed. |
| `slack` | `urlSecret` | Slack incoming webhook URL. Sends plain text. |
| `ntfy` | `urlSecret`, `tokenSecret`? | ntfy topic URL, optional access token. |
| `webhook` | `urlSecret`, `signingSecret` | JSON POST signed with HMAC-SHA256. |

Every target also accepts:

- `categories`: only send these categories.
- `payload`: `full` includes the message and page URL, and for webhooks also the context fields. `summary` leaves those out. Webhooks default to `summary`, the others to `full`.

Contact addresses and system information are never sent to targets. You can see them only in `/admin`.

Deliveries that fail with a network error, a timeout, 408, 429 or 5xx are retried after 1 minute, 5 minutes, 30 minutes and 2 hours, plus up to 10% random jitter, or later if the target's `Retry-After` asks for it (capped at 2 hours). Other errors fail at once. Each delivery gets at most 5 attempts.

### Verify webhook signatures

A webhook request has two headers:

- `tellbox-delivery`: the delivery ID. It stays the same across retries, so you can use it to drop duplicates.
- `tellbox-signature`: `t=<unix seconds>,v1=<hex>`. `v1` is the HMAC-SHA256 of `<t>.<delivery ID>.<raw body>`, keyed with the signing secret.

Compute the HMAC yourself and compare it in constant time. Reject old timestamps.

## Set up /admin and /mcp

Both paths are off until you configure Cloudflare Access. With `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` empty, they answer 404.

1. In Cloudflare One, create a self-hosted Access application that covers both `/admin` and `/mcp` on the Worker's hostname. If it covers only one path, the other answers 403.
2. Add a policy for the people who may read feedback.
3. To connect agents, create a service token and add a Service Auth policy for it.
4. Set `ACCESS_TEAM_DOMAIN` (for example `https://<team>.cloudflareaccess.com`) and `ACCESS_AUD` (the application's audience tag) in `wrangler.jsonc`.
5. Optional: set `ADMIN_URL` (for example `https://feedback.tellbox.dev/admin`). Chat messages then link to each submission in the viewer.

`/admin` accepts only people who signed in with an email address. It refuses service tokens, because the viewer shows visitors' contact addresses.

`/mcp` accepts both people and service tokens. It offers three tools:

- `list_feedback`: filter by site, category, status and date, with paging.
- `get_feedback`: one submission with its full message, context, system information and deliveries.
- `set_feedback_status`: mark a submission `done` or reopen it as `new`.

The MCP server never returns contact addresses and can't delete anything. Agents connect with the service token's `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers. For example, in Claude Code:

```sh
claude mcp add --transport http tellbox https://feedback.tellbox.dev/mcp \
  --header "CF-Access-Client-Id: <id>" --header "CF-Access-Client-Secret: <secret>"
```

## What tellbox stores

For each submission, D1 holds the category, rating, message and the time it was sent. It holds these only when the site and visitor provide them:

- the contact email;
- the page URL, in the site's `pageUrl` mode, without credentials and with the `redactPaths` segments replaced;
- the site's context fields;
- the system snapshot, only when the visitor ticks the box. They can preview it first. It includes the viewport, screen size, pixel ratio, orientation, color scheme, language, browser, OS and device type.

The Worker doesn't store IP addresses. The rate limiter keys on a daily hash of the IP address. Invocation logs are off, because they can contain request details. Submissions and their deliveries are deleted after `retentionDays`.

## Develop locally

1. Copy `apps/worker/.dev.vars.example` to `apps/worker/.dev.vars`. Set `TURNSTILE_SECRET` to Cloudflare's always-pass test secret, `1x0000000000000000000000000000000AA`.
2. Create the local database, in `apps/worker`:

   ```sh
   yarn wrangler d1 migrations apply tellbox --local
   ```

3. Start the Worker on port 8787:

   ```sh
   yarn workspace @tellbox/worker dev
   ```

4. In a second terminal, start the demo page at `http://localhost:3000`:

   ```sh
   yarn workspace @tellbox/widget demo
   ```

The example site in `wrangler.jsonc` allows `http://localhost:3000` and uses Turnstile's test site key.

To work on the website instead of the demo page, run `yarn workspace @tellbox/site dev` in the second terminal. It also serves `http://localhost:3000`, and its demos send to the local Worker.

Checks:

```sh
yarn workspace @tellbox/worker typecheck
yarn workspace @tellbox/worker test
yarn workspace @tellbox/core typecheck
yarn workspace @tellbox/core test
yarn workspace @tellbox/widget typecheck
yarn workspace @tellbox/widget test
yarn workspace @tellbox/widget build && yarn workspace @tellbox/widget size
yarn check:docs
```

`yarn check:docs` type-checks the TypeScript samples in the docs against `@tellbox/core`'s published types. To skip a sample, write its fence as ` ```ts nocheck `. The Worker tests run in the Workers runtime with a local D1 database. The gzip limits are 15 KB for the widget and 4.5 KB for `@tellbox/core`.
