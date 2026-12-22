// Trägt alle App-Dateien mit Prüfsumme in docs/sw.js ein. Jede Änderung in docs/ ergibt so eine neue sw.js →
// Browser installieren die neue Version vollständig und geprüft.
//   node tools/stamp.mjs          → schreibt docs/sw.js (ob sie aktuell ist, prüfen die Tests)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const docs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const swPath = path.join(docs, 'sw.js');
const NOT_CACHED = ['sw.js', 'config.js']; // config.js: Netz zuerst, wird auf GitHub geändert

/** docs/sw.js mit aktuellem Block GENERIERT. */
export function stampedSw() {
  const files = fs
    .readdirSync(docs, { recursive: true })
    .map(f => f.split(path.sep).join('/'))
    .filter(f => /^[^.].*\.\w+$/.test(f) && !NOT_CACHED.includes(f))
    .sort();
  const shell = files.map(f => `  './${f}': 'sha256-${crypto.createHash('sha256').update(fs.readFileSync(path.join(docs, f))).digest('base64')}',`).join('\n');
  const build = crypto.createHash('sha256').update(shell).digest('hex').slice(0, 12);
  return fs
    .readFileSync(swPath, 'utf8')
    .replace(/const BUILD = [\s\S]*?\n\/\/ ENDE GENERIERT/, `const BUILD = '${build}';\nconst SHELL = {\n${shell}\n};\n// ENDE GENERIERT`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(swPath, stampedSw());
  console.log('docs/sw.js aktualisiert');
}
