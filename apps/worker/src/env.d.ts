// Some deployments omit the rate limiter.
type WorkerEnv = Omit<Env, 'SITES' | 'SUBMIT_LIMITER'> & { SITES: string; SUBMIT_LIMITER?: Env['SUBMIT_LIMITER'] };
