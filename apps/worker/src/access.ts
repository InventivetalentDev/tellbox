import { createRemoteJWKSet, jwtVerify } from 'jose';

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export async function verifyAccess(request: Request, env: WorkerEnv): Promise<boolean> {
	const token = request.headers.get('Cf-Access-Jwt-Assertion');
	if (!token) return false;

	try {
		const issuer = env.ACCESS_TEAM_DOMAIN.replace(/\/$/, '');
		let jwks = keySets.get(issuer);
		if (!jwks) {
			jwks = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer));
			keySets.set(issuer, jwks);
		}
		await jwtVerify(token, jwks, {
			issuer,
			audience: env.ACCESS_AUD,
			algorithms: ['RS256'],
		});
		return true;
	} catch {
		return false;
	}
}
