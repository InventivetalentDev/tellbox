import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

// dist/esm/core.js only re-exports a shared chunk, so measure core bundled on its own.
const core = await build({ entryPoints: ['src/core.ts'], bundle: true, minify: true, format: 'esm', target: 'es2022', write: false });
const checks = [
	['dist/public/v1/widget.js', readFileSync('dist/public/v1/widget.js'), 15 * 1024],
	['core (src/core.ts bundled)', core.outputFiles[0].contents, 3 * 1024],
];
for (const [name, contents, limit] of checks) {
	const bytes = gzipSync(contents).length;
	console.log(`${name}: ${bytes} bytes gzip (limit ${limit})`);
	if (bytes > limit) {
		console.error(`${name} exceeds its gzip budget by ${bytes - limit} bytes`);
		process.exitCode = 1;
	}
}
