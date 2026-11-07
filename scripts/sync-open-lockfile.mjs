// Project the public workspace dependency closure from the root lockfile.
// No private importer names or links are copied into the public repository.
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
// yaml is supplied by the pinned Harness dependency graph; resolve via pnpm's public hoist.
const { parse, stringify } = require('../node_modules/.pnpm/node_modules/yaml');
const root = parse(await readFile('pnpm-lock.yaml', 'utf8'));
const manifest = JSON.parse(await readFile('open/package.json', 'utf8'));
const result = { lockfileVersion: root.lockfileVersion, settings: root.settings, importers: { '.': {} }, packages: {}, snapshots: {} };
for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
  if (!manifest[section]) continue;
  result.importers['.'][section] = {};
  for (const name of Object.keys(manifest[section])) {
    const dependency = root.importers['.'][section]?.[name];
    if (!dependency || dependency.specifier !== manifest[section][name]) throw Error(`Root lock differs for ${name}`);
    result.importers['.'][section][name] = dependency;
  }
}
for (const [path, importer] of Object.entries(root.importers))
  if (path.startsWith('open/')) result.importers[path.slice(5)] = importer;
function visit(name, version) {
  if (version.startsWith('link:')) return;
  const key = root.snapshots[`${name}@${version}`] ? `${name}@${version}` : version;
  if (result.snapshots[key]) return;
  const snapshot = root.snapshots[key];
  if (!snapshot) throw Error(`Missing lock snapshot: ${name}@${version}`);
  const base = key.split('(')[0];
  if (!root.packages[base]) throw Error(`Missing package: ${base}`);
  result.packages[base] = root.packages[base];
  result.snapshots[key] = snapshot;
  for (const section of ['dependencies', 'optionalDependencies'])
    for (const [dep, value] of Object.entries(snapshot[section] || {})) visit(dep, value);
}
for (const importer of Object.values(result.importers))
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies'])
    for (const [name, value] of Object.entries(importer[section] || {})) visit(name, value.version);
for (const key of ['packages', 'snapshots']) result[key] = Object.fromEntries(Object.entries(result[key]).sort(([a], [b]) => a.localeCompare(b)));
await writeFile('open/pnpm-lock.yaml', stringify(result, { lineWidth: 0 }));
console.log('Updated public dependency closure without private importers.');
