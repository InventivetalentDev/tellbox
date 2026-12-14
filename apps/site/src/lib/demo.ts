// The tellbox Worker and site that the live demo sends to.
// `yarn dev` uses a local Worker (`yarn workspace @tellbox/worker dev`) and its `example` site.
// Set PUBLIC_DEMO_ENDPOINT and PUBLIC_DEMO_SITE to point a build somewhere else.
export const demo = {
	endpoint: import.meta.env.PUBLIC_DEMO_ENDPOINT ?? (import.meta.env.DEV ? 'http://localhost:8787' : 'https://feedback.tellbox.dev'),
	site: import.meta.env.PUBLIC_DEMO_SITE ?? (import.meta.env.DEV ? 'example' : 'demo'),
};

export const repoUrl = 'https://github.com/InventivetalentDev/tellbox';
export const npmUrl = 'https://www.npmjs.com/package/@tellbox/core';
