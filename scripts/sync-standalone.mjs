import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const built = path.join(root, 'dist', 'index.html');
const standalone = path.join(root, 'Scarlet Gambit Helper.html');

if (!fs.existsSync(built)) {
  console.error('Missing built file:', built);
  process.exit(1);
}

fs.copyFileSync(built, standalone);
const kb = (fs.statSync(standalone).size / 1024).toFixed(1);
console.log(`Synced standalone bundle -> ${standalone} (${kb} KB)`);
