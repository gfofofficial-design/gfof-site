import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SITE = 'e0aa8628-b13e-4ed3-a0aa-e8aff507454c';
const BRANCH = 'review/held-beta-rollback-config-deny-20261220';
const members = {
  '404.html': [44, '57aeed56e71b94eb65ed88299e4f51a2d4f376a490010b8a20e331ed86ffcce1'],
  '_headers': [310, '75573becd56073812c39c2adc22dc5651f17ee987970fb211342d8548eec232f'],
};

function requireExact(condition, message) {
  if (!condition) throw new Error(message);
}

const base = fileURLToPath(new URL('.', import.meta.url));
const identityChecks = {
  CONTEXT: process.env.CONTEXT === 'deploy-preview',
  SITE_ID: process.env.SITE_ID === SITE,
  HEAD: process.env.HEAD === BRANCH,
  REVIEW_ID: /^[1-9][0-9]*$/.test(process.env.REVIEW_ID ?? ''),
  COMMIT_REF: /^[a-f0-9]{40}$/.test(process.env.COMMIT_REF ?? ''),
};
const failedChecks = Object.keys(identityChecks).filter((field) => !identityChecks[field]);
requireExact(failedChecks.length === 0, `Preview identity check failed for ${failedChecks.join(', ')}.`);
requireExact(realpathSync(process.cwd()) === realpathSync(base), 'Unexpected preview build directory.');

const configPath = new URL('../netlify.toml', import.meta.url);
requireExact(lstatSync(configPath).isFile(), 'Expected a regular preview config file.');
const configHash = createHash('sha256').update(readFileSync(configPath)).digest('hex');
requireExact(configHash === '089e141a8debc26a4c44065988b2b8b74c7c03509208050eea3ed96a8f04c96b', 'The exact config-path 404 rule is missing or the preview config changed.');


const expectedSources = [
  ...Object.keys(members).map((name) => `rollback-preview/publish/${name}`),
  'rollback-preview/verify-fallback.mjs',
].sort();
const sourceTree = spawnSync('git', [
  'ls-tree', '-r', '-z', '--full-tree', process.env.COMMIT_REF, '--', 'rollback-preview/',
], { cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', maxBuffer: 16384 });
requireExact(sourceTree.status === 0, 'Unable to read the preview source commit.');
const sourcePaths = sourceTree.stdout.split('\0').filter(Boolean)
  .map((entry) => entry.match(/^100644 blob [a-f0-9]{40}\t(.+)$/)?.[1]).sort();
requireExact(sourcePaths.length === expectedSources.length
  && sourcePaths.every((path, index) => path === expectedSources[index]), 'Unexpected tracked preview source.');

const functions = new URL('./no-functions', import.meta.url);
const functionDirectory = lstatSync(functions, { throwIfNoEntry: false });
requireExact(!functionDirectory || (functionDirectory.isDirectory() && readdirSync(functions).length === 0),
  'Expected an empty preview functions directory.');

const output = new URL('./publish/', import.meta.url);
const outputDirectory = lstatSync(new URL('./publish', import.meta.url));
requireExact(outputDirectory.isDirectory() && !outputDirectory.isSymbolicLink(), 'Expected a regular publish directory.');
requireExact(readdirSync(output).sort().join(',') === Object.keys(members).join(','),
  'Expected exactly 404.html and _headers.');

const verified = {};
for (const [name, [bytes, sha256]] of Object.entries(members)) {
  const path = new URL(name, output);
  const metadata = lstatSync(path);
  requireExact(metadata.isFile() && metadata.size === bytes, `Unexpected publish file: ${name}`);
  const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
  requireExact(digest === sha256, `Publish file changed: ${name}`);
  verified[name] = { bytes, sha256 };
}

console.log(JSON.stringify({ state: 'exact_held_rollback_publish_input_verified', files: verified }));
