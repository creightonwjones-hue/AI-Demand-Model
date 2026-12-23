// Telecom bust test report: npm run engine:telecom → data/build/telecom-test.json (src/engine/telecom-test.ts).
import { readFileSync, writeFileSync } from 'node:fs';
import { loadBuild, loadParams, loadTheories } from '../../src/engine/node-io';
import { parseTelecom, telecomReport, type Bust } from '../../src/engine/telecom-test';

const r = telecomReport(loadBuild(), loadParams(), loadTheories(), parseTelecom(readFileSync('data/manual/telecom-bust.csv', 'utf8')), '2026-12-19', '2026Q3');
const round = (_: string, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(6)) : v);
writeFileSync('data/build/telecom-test.json', `${JSON.stringify(r, round, 2)}\n`);
const pct = (x: number) => `${(x * 100).toFixed(0)}%`.padStart(5);
const line = (n: string, b: Bust) => console.log(n.padEnd(22), 'rise', pct(b.rise), 'peak', b.peak, 'fall after 4q', pct(b.fall4), '8q', pct(b.fall8), 'deepest', pct(b.fall), b.trough);
for (const [n, b] of Object.entries(r.actual)) line(`actual ${n}`, b);
for (const [n, b] of Object.entries(r.rule)) line(`rule ${n}`, b);
for (const [n, m] of Object.entries(r.wholeModel)) { line(`AI model ${n}`, m.bust); console.log('   fails', m.fails.join(', ') || 'nobody', '| revenue $B', m.revenue.map(x => (x / 1e9).toFixed(0)).join(' ')); }
