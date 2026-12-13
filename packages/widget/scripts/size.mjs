import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

for (const [file, limit] of [['dist/public/v1/widget.js', 15 * 1024], ['dist/esm/core.js', 3 * 1024]]) {
	const bytes = gzipSync(readFileSync(new URL('../' + file, import.meta.url))).length;
	console.log(`${file}: ${bytes} bytes gzip (limit ${limit})`);
	if (bytes > limit) {
		console.error(`${file} exceeds its gzip budget by ${bytes - limit} bytes`);
		process.exitCode = 1;
	}
}
