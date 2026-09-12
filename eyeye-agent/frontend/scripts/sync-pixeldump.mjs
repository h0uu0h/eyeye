import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = path.join(root, 'src/child-world/pixel');
const source = path.resolve(process.argv.find(arg => arg.startsWith('--source='))?.slice(9) || '/Users/mac/PixelDump');
const files = ['terrain.ts', 'terrain-renderer.ts', 'terrain-resources.ts', 'terrain-scene.ts', 'explorer.ts', 'explorer-sprite.ts'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
if (process.argv.includes('--check')) {
  const manifest = JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8'));
  for (const name of files) {
    const digest = hash(fs.readFileSync(path.join(target, name)));
    if (digest !== manifest.files[name]) throw new Error(`Imported resource changed: ${name}`);
    if (fs.existsSync(source) && digest !== hash(fs.readFileSync(path.join(source, 'lib', name)))) throw new Error(`PixelDump has a newer resource: ${name}`);
  }
  console.log(`PixelDump: ${files.length} production modules verified against the import manifest${fs.existsSync(source) ? ' and source' : ''}.`);
} else {
  fs.mkdirSync(target, { recursive: true });
  const manifest = { source: 'PixelDump/lib', sourceRevision: 'working-tree', importedAt: new Date().toISOString(), files: {} };
  for (const name of files) {
    const bytes = fs.readFileSync(path.join(source, 'lib', name));
    fs.writeFileSync(path.join(target, name), bytes);
    manifest.files[name] = hash(bytes);
  }
  fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Imported ${files.length} PixelDump production modules.`);
}
