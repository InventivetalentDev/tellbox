// Some deployments omit the rate limiter.
type WorkerEnv = Omit<Env, 'SITES' | 'SUBMIT_LIMITER' | 'ACCESS_TEAM_DOMAIN' | 'ACCESS_AUD' | 'ADMIN_URL'> & {
	SITES: unknown;
	SUBMIT_LIMITER?: Env['SUBMIT_LIMITER'];
	ACCESS_TEAM_DOMAIN: string;
	ACCESS_AUD: string;
	ADMIN_URL: string;
};
