// Step P Task 1: the npm → Python wrapper explains how to install uv when it is missing (Review Focus 3).
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('scripts/py.mjs', () => {
  it('explains how to install uv when it is missing', () => {
    const r = spawnSync(process.execPath, ['scripts/py.mjs', 'test'], { env: { ...process.env, PATH: '/nonexistent' }, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr + r.stdout).toMatch(/Install it: https:\/\/docs\.astral\.sh\/uv/);
  });
});
