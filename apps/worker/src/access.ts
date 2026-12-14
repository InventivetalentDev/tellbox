import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export async function verifyAccess(request: Request, env: WorkerEnv): Promise<JWTPayload | false> {
	const token = request.headers.get('Cf-Access-Jwt-Assertion');
	if (!token) return false;

	try {
		const issuer = env.ACCESS_TEAM_DOMAIN.replace(/\/$/, '');
		let jwks = keySets.get(issuer);
		if (!jwks) {
			jwks = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer));
			keySets.set(issuer, jwks);
		}
		const { payload } = await jwtVerify(token, jwks, {
			issuer,
			audience: env.ACCESS_AUD,
			algorithms: ['RS256'],
		});
		return payload;
	} catch {
		return false;
	}
}
