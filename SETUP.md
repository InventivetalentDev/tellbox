# Deploy tellbox

These instructions are for an AI coding agent that deploys a tellbox Worker into the Cloudflare account of the person it works for. When the Worker works, continue with [INTEGRATE.md](https://tellbox.dev/integrate.md) to add the form to their site.

If the human already has a tellbox Worker, skip to [Verify](#4-verify) and then integrate.

The latest version of this file is at `https://tellbox.dev/setup.md`. The [Deploy](https://tellbox.dev/docs/deploy.md) and [Configure a site](https://tellbox.dev/docs/configure-a-site.md) docs have more detail on each step.

## Rules

- **The human owns the accounts and secrets.** Never ask them to paste a secret, token or password into the chat. Never run `wrangler secret put` yourself: without a terminal it reads the value from standard input, so it hangs or stores an empty secret. Give the human the exact commands to run in their own terminal, then check the names with `yarn wrangler secret list`, which shows names only.
- **Never print, log or commit secret values.** Don't write them into `wrangler.jsonc`, scripts or notes. `apps/worker/.dev.vars` is git-ignored; keep it that way.
- **Confirm the plan before you create anything.** Show the human the config you plan to deploy, and wait for their yes before you create the database or deploy.
- **Keep the deployment config out of upstream.** The database ID, `SITES` and routes belong in the human's fork or private copy of the tellbox repository, never in a pull request to tellbox.
- **Keep tellbox apart from the site.** Deploy from a separate clone of tellbox, not from inside the repository of the site that will use it.

## 1. Ask first

Ask the human these questions in one message:

1. **Where to deploy from:** an existing fork or private copy of tellbox, or a new clone of `https://github.com/InventivetalentDev/tellbox` in a directory they choose.
2. **Hostname:** the Worker's hostname, such as `feedback.example.org`. Its domain must be a zone in the same Cloudflare account.
3. **Data location:** the Deploy docs create the database in the EU jurisdiction (`--jurisdiction eu`). Ask whether that fits.
4. **Sites:** for each site that will send feedback:
   - an ID, such as `my-site`;
   - its origins, such as production and staging;
   - its categories and which one opens by default. The IDs `bug`, `feature` and `general` have built-in English and German labels; other IDs need a `label`;
   - a rating (thumbs, stars or none) and the categories that show it;
   - whether to show an optional email field;
   - how much of the page URL to store: `full`, `path` or `off`;
   - the categories that offer a system info snapshot, if any;
   - how many days to keep submissions.
5. **Targets:** for each site, where to send feedback (Discord, Slack, ntfy or a signed webhook), which categories go to each target, and whether a target gets the full text or a summary. The human types the URLs and tokens at the secret prompts.
6. **Turnstile:** ask the human to create a Turnstile widget in the Cloudflare dashboard (Turnstile, then Add widget) with the sites' hostnames, and to tell you its site key. The site key is public. The human stores the secret key themselves in step 2.
7. **Viewer and MCP:** whether to set up `/admin` and `/mcp` now. Both need Cloudflare One with Access.

Then show the human the `SITES` JSON and the route you plan to deploy, and wait for their yes.

## 2. Deploy

1. Clone the repository if needed, and install dependencies from its root:

   ```sh
   git clone https://github.com/InventivetalentDev/tellbox.git
   cd tellbox
   yarn install
   ```

2. Ask the human to log in to Cloudflare in their own terminal, in `apps/worker`: `yarn wrangler login`. Or they export `CLOUDFLARE_API_TOKEN` in the shell before they start you. Check the login with `yarn wrangler whoami`.

3. Create the database, and put the `database_id` from the output into `apps/worker/wrangler.jsonc`:

   ```sh
   cd apps/worker
   yarn wrangler d1 create tellbox --jurisdiction eu
   ```

4. Apply the migrations:

   ```sh
   yarn wrangler d1 migrations apply tellbox --remote
   ```

5. Ask the human to store the Turnstile secret key, in their own terminal in `apps/worker`. Wrangler prompts for the value. If the Worker doesn't exist yet, Wrangler asks whether to create it; they answer yes.

   ```sh
   yarn wrangler secret put TURNSTILE_SECRET
   ```

   Sites with different Turnstile widgets need one secret each, such as `TURNSTILE_SECRET_BLOG`. Each site's `turnstile.secret` holds the secret's name.

6. Ask the human to store one secret per target URL or token in the same way, such as `DISCORD_WEBHOOK_URL`. A signed webhook also needs a signing secret that the receiving server knows; the human creates it. Then check the names with `yarn wrangler secret list`.

7. Replace the example in `SITES` in `wrangler.jsonc` with the human's sites. Remove the example site: it allows `http://localhost:3000` and uses Turnstile's test key. `SITES` must stay under 5 KB.

8. Add the hostname as a custom domain in `wrangler.jsonc`:

   ```jsonc
   "routes": [{ "pattern": "feedback.example.org", "custom_domain": true }]
   ```

9. Build the widget and deploy:

   ```sh
   yarn deploy
   ```

## 3. Optional: set up /admin and /mcp

The human does the Cloudflare One steps in the dashboard. You change the config.

1. Ask the human to create a self-hosted Access application that covers both `/admin` and `/mcp` on the Worker's hostname, with a policy for the people who may read feedback. For agents that read feedback over MCP, they also create a service token and a Service Auth policy.
2. Ask for the team domain, such as `https://<team>.cloudflareaccess.com`, and the application's audience tag. Neither is secret.
3. Set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `wrangler.jsonc`. Optionally set `ADMIN_URL`, such as `https://feedback.example.org/admin`, so chat messages link to each submission.
4. Deploy again with `yarn deploy`.

The service token's client secret goes into the MCP client's config on the human's machine, never into the repository. The human runs that command themselves; the [Set up /admin and /mcp](https://tellbox.dev/docs/set-up-admin-and-mcp.md) docs show it for Claude Code.

## 4. Verify

Replace `feedback.example.org`, `my-site` and `https://example.org` with the real hostname, site ID and one of the site's origins.

1. The widget script loads:

   ```sh
   curl -sI https://feedback.example.org/v1/widget.js
   ```

   Expect `200`.

2. The form loads for an allowed origin:

   ```sh
   curl -si -H 'Origin: https://example.org' https://feedback.example.org/v1/sites/my-site/form
   ```

   Expect `200`, an `access-control-allow-origin: https://example.org` header, and JSON with the site's categories. If the header is missing, the origin isn't in `allowedOrigins`. If every request answers `500` with `{"error":"internal"}`, `SITES` is invalid: run `yarn wrangler tail` and repeat the request to see which field is wrong.

3. Send a test submission. Ask the human to open a page on one of the site's origins and run this in the browser console, then send a short test message. If the page's Content Security Policy blocks the script, use a page without one.

   ```js
   const script = document.createElement('script');
   script.src = 'https://feedback.example.org/v1/widget.js';
   script.dataset.site = 'my-site';
   script.onload = () => Tellbox.open();
   document.head.append(script);
   ```

4. Check that the submission was stored and delivered:

   ```sh
   yarn wrangler d1 execute tellbox --remote --command "SELECT id, site_id, category, created_at FROM submissions ORDER BY created_at DESC LIMIT 5"
   yarn wrangler d1 execute tellbox --remote --command "SELECT target_id, state, attempts, last_error FROM deliveries ORDER BY due_at DESC LIMIT 10"
   ```

   Each target should show `sent`. A `pending` delivery waits for a retry: the cron trigger retries after 1 minute, 5 minutes, 30 minutes and 2 hours. A `failed` delivery with a `last_error` usually means a wrong URL or token. Ask the human to confirm that the message arrived in each target.

5. Without Access, `/admin` and `/mcp` answer `404`. With Access set up, opening `https://feedback.example.org/admin` in a browser shows the Access sign-in page.

## 5. Hand over

Tell the human:

- the Worker's URL and the site IDs;
- the names of the secrets you set, never their values;
- which checks passed, and anything you couldn't verify;
- the next step: adding the form to their site with [INTEGRATE.md](https://tellbox.dev/integrate.md).
