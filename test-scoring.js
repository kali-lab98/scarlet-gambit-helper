// Run with: node test-scoring.js (or: npm test)
// Runs the Vitest scoring & engine regression suite (tests/engine/scoring.test.ts).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const vitestCli = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
const res = spawnSync(process.execPath, [vitestCli, 'run', 'tests/engine/scoring.test.ts'], {
  cwd: root,
  stdio: 'inherit',
});
process.exit(res.status ?? 1);
