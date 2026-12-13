import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
	const migrations = await readD1Migrations('./migrations');
	const site = {
		id: 'example',
		revision: 1,
		allowedOrigins: ['https://example.com', 'http://localhost:3000'],
		categories: [
			{ id: 'bug', requiresText: true, label: { en: 'Bug' } },
			{ id: 'general', requiresText: false },
		],
		defaultCategory: 'bug',
		rating: { kind: 'thumbs', categories: ['general'] },
		contact: true,
		pageUrl: 'path',
		systemInfo: { categories: ['bug'] },
		retentionDays: 30,
		turnstile: { siteKey: '1x00000000000000000000AA', secret: 'TURNSTILE_SECRET' },
		targets: [
			{ id: 'discord', type: 'discord', urlSecret: 'DISCORD_WEBHOOK_URL', categories: ['bug'] },
			{ id: 'slack', type: 'slack', urlSecret: 'SLACK_WEBHOOK_URL', categories: ['general'] },
			{ id: 'ntfy', type: 'ntfy', urlSecret: 'NTFY_URL', tokenSecret: 'NTFY_TOKEN', categories: ['general'] },
			{ id: 'webhook', type: 'webhook', urlSecret: 'WEBHOOK_URL', signingSecret: 'WEBHOOK_SIGNING_SECRET' },
		],
	};
	return {
		plugins: [
			cloudflareTest({
				wrangler: { configPath: './wrangler.jsonc' },
				miniflare: {
					bindings: {
						TEST_MIGRATIONS: migrations,
						SITES: [site, { ...site, id: 'other', pageUrl: 'off', targets: [] }],
						ACCESS_TEAM_DOMAIN: 'https://test.cloudflareaccess.com',
						ACCESS_AUD: 'test-aud',
						ADMIN_URL: 'https://feedback.example.com/admin',
						TURNSTILE_SECRET: 'test-turnstile',
						DISCORD_WEBHOOK_URL: 'https://example.com/discord',
						SLACK_WEBHOOK_URL: 'https://example.com/slack',
						NTFY_URL: 'https://example.com/ntfy',
						NTFY_TOKEN: 'test-ntfy',
						WEBHOOK_URL: 'https://example.com/webhook',
						WEBHOOK_SIGNING_SECRET: 'test-signing',
					},
				},
			}),
		],
		test: { setupFiles: ['./test/apply-migrations.ts'] },
	};
});
