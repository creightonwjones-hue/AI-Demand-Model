// Runs the Python tools (python/, package aidm) for the npm scripts: node scripts/py.mjs <aidm args…>.
// If uv is not installed, says how to install it instead of failing with "command not found".
import { spawnSync } from 'node:child_process';

const probe = spawnSync('uv', ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' });
if (probe.error || probe.status !== 0) {
  console.error('Python tools need uv. Install it: https://docs.astral.sh/uv/getting-started/installation/ then run: uv sync --project python');
  process.exit(1);
}
const r = spawnSync('uv', ['run', '--project', 'python', 'aidm', ...process.argv.slice(2)], { stdio: 'inherit', shell: process.platform === 'win32' });
process.exit(r.status ?? 1);
