// True-forecast and false-alarm report: npm run engine:booms → data/build/boom-tests.json (src/engine/boom-tests.ts).
import { readFileSync, writeFileSync } from 'node:fs';
import { boomReport } from '../../src/engine/boom-tests';
import { loadParams, loadTheories } from '../../src/engine/node-io';
import { parseTelecom } from '../../src/engine/telecom-test';

const read = (f: string) => parseTelecom(readFileSync(`data/manual/${f}.csv`, 'utf8'));
const r = boomReport(read('telecom-bust'), read('boom-tests'), loadParams(), loadTheories());
const round = (_: string, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(4)) : v);
writeFileSync('data/build/boom-tests.json', `${JSON.stringify(r, round, 2)}\n`);
const pct = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(', ');
for (const t of r.trueForecast) console.log(`telecom known to ${t.knownTo}: real fall ${(t.real * 100).toFixed(0)}% | predicted ${pct(t.predicted)} | crash chance ${pct(t.crashChance)}`);
for (const [c, f] of Object.entries(r.falseAlarms)) {
  console.log(`${c} ${f.from}–${f.to}: demand x${f.demandGrowth.toFixed(1)}, buying x${f.buyingGrowth.toFixed(1)}, average crash chance in calm ${f.crashChance.calm?.toFixed(2)}, before a crash ${f.crashChance.beforeCrash?.toFixed(2) ?? '-'}`);
  for (const [base, scores] of [['from boom start', f.scores], ['recent base', f.recentBase], ['recent, no memory', f.recentBaseNoMemory]] as const)
    for (const [v, s] of Object.entries(scores)) console.log(`   ${base.padEnd(18)} ${v.padEnd(17)} crashes caught ${s.caught}/${s.crashes}  false alarms ${s.falseAlarms}/${s.calm}`);
}
