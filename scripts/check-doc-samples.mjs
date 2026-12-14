// Type-checks the TypeScript samples in the docs against @tellbox/core's published types,
// so a sample can't call an API that no longer exists or has changed shape.
//
// Every ```ts block in the files below is checked as its own module. To leave a block out,
// write its fence as ```ts nocheck. The site renders both kinds the same way. Only blocks marked
// exactly `ts` are checked, so write samples as ```ts rather than ```typescript or ```tsx.
//
// Run it with `yarn check:docs`.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sources = ['README.md', 'INTEGRATE.md', 'packages/core/README.md'];
// The home page's @tellbox/core demo shows parts of these files as code; each file is one sample.
const snippetDir = 'apps/site/src/demo-snippets';
const work = join(root, 'node_modules/.cache/tellbox-doc-samples');

rmSync(work, { recursive: true, force: true });

// Install the package as npm users get it: the declarations from `tsc -p tsconfig.build.json`
// behind the exports map that publishing uses.
const corePackage = JSON.parse(readFileSync(join(root, 'packages/core/package.json'), 'utf8'));
const coreDir = join(work, 'node_modules/@tellbox/core');
mkdirSync(coreDir, { recursive: true });
writeFileSync(join(coreDir, 'package.json'), JSON.stringify({
	name: corePackage.name,
	type: corePackage.type,
	exports: corePackage.publishConfig.exports,
}));
tsc(['-p', join(root, 'packages/core/tsconfig.build.json'), '--outDir', join(coreDir, 'dist')]);

// Extract the samples. Each one records where its block starts, to map errors back to the docs.
const samples = [];
for (const source of sources) {
	const lines = readFileSync(join(root, source), 'utf8').split(/\r?\n/);
	let start;
	for (const [index, line] of lines.entries()) {
		const fence = /^\s*```(.*)$/.exec(line);
		if (!fence) continue;
		if (start === undefined) {
			start = fence[1].trim() === 'ts' ? index : null;
		} else {
			if (start !== null) {
				const indent = /^\s*/.exec(lines[start])[0].length;
				const code = lines.slice(start + 1, index).map(text => text.slice(indent)).join('\n');
				samples.push({ source, line: start + 2, code });
			}
			start = undefined;
		}
	}
	if (start !== undefined) throw new Error(`${source} has a code fence that isn't closed`);
}
if (!samples.length) throw new Error('Found no ```ts samples in the docs');
for (const name of readdirSync(join(root, snippetDir)).filter(file => file.endsWith('.ts'))) {
	const source = `${snippetDir}/${name}`;
	samples.push({ source, line: 1, code: readFileSync(join(root, source), 'utf8') });
}

const files = samples.map(({ source, line, code }, index) => {
	const file = `samples/${index}.ts`;
	mkdirSync(join(work, 'samples'), { recursive: true });
	// `export {}` makes each sample a module, so top-level await works and names don't clash.
	writeFileSync(join(work, file), `${code}\nexport {};\n`);
	return { file, source, line };
});

writeFileSync(join(work, 'tsconfig.json'), JSON.stringify({
	compilerOptions: {
		target: 'es2022',
		module: 'esnext',
		moduleResolution: 'bundler',
		lib: ['es2022', 'dom', 'dom.iterable'],
		strict: true,
		noEmit: true,
		skipLibCheck: false,
	},
	files: files.map(({ file }) => file),
}));

const result = spawnSync('tsc', ['-p', work, '--pretty', 'false'], { cwd: work, encoding: 'utf8', shell: process.platform === 'win32' });
if (result.error) throw result.error;
if (result.status !== 0) {
	// Rewrite `samples/3.ts(4,5)` to the docs file and line, such as `INTEGRATE.md:120:5`.
	const output = (result.stdout + result.stderr).replace(/samples\/(\d+)\.ts\((\d+),(\d+)\)/g, (_, index, line, column) => {
		const sample = files[Number(index)];
		return `${sample.source}:${sample.line + Number(line) - 1}:${column}`;
	});
	process.stderr.write(output);
	process.exit(1);
}
console.log(`Checked ${samples.length} TypeScript samples in ${[...new Set(samples.map(({ source }) => source))].join(', ')}.`);

function tsc(args) {
	const run = spawnSync('tsc', args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
	if (run.error) throw run.error;
	if (run.status !== 0) {
		console.error(`tsc ${args.map(arg => relative(root, arg) || arg).join(' ')} failed`);
		process.exit(run.status ?? 1);
	}
}
