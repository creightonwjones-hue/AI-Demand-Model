// True-forecast and false-alarm report: npm run engine:booms → data/build/boom-tests.json (src/engine/boom-tests.ts).
import { readFileSync, writeFileSync } from 'node:fs';
import { boomReport } from '../../src/engine/boom-tests';
import { parseGrowers, parseHistory, type Spread } from '../../src/engine/demand-errors';
import { loadParams, loadTheories } from '../../src/engine/node-io';
import { parseTelecom } from '../../src/engine/telecom-test';

const text = (f: string) => readFileSync(`data/manual/${f}.csv`, 'utf8');
const read = (f: string) => parseTelecom(readFileSync(`data/manual/${f}.csv`, 'utf8'));
const r = boomReport(read('telecom-bust'), read('boom-tests'), loadParams(), loadTheories(), parseHistory(text('demand-history')), parseGrowers(text('fast-growers')));
const round = (_: string, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(4)) : v);
writeFileSync('data/build/boom-tests.json', `${JSON.stringify(r, round, 2)}\n`);
const pct = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(', ');
for (const t of r.trueForecast) console.log(`telecom known to ${t.knownTo}: real fall ${(t.real * 100).toFixed(0)}% | predicted ${pct(t.predicted)} | crash chance ${pct(t.crashChance)} | measured errors ${(t.crashChanceMeasured * 100).toFixed(0)}%`);
for (const [c, f] of Object.entries(r.falseAlarms)) {
  console.log(`${c} ${f.from}–${f.to}: demand x${f.demandGrowth.toFixed(1)}, buying x${f.buyingGrowth.toFixed(1)}, average crash chance in calm ${f.crashChance.calm?.toFixed(2)}, before a crash ${f.crashChance.beforeCrash?.toFixed(2) ?? '-'}; measured errors ${f.crashChanceMeasured.calm?.toFixed(2)}, ${f.crashChanceMeasured.beforeCrash?.toFixed(2) ?? '-'}`);
  for (const [base, scores] of [['from boom start', f.scores], ['recent base', f.recentBase], ['recent, no memory', f.recentBaseNoMemory]] as const)
    for (const [v, s] of Object.entries(scores)) console.log(`   ${base.padEnd(18)} ${v.padEnd(17)} crashes caught ${s.caught}/${s.crashes}  false alarms ${s.falseAlarms}/${s.calm}`);
}
for (const [g, e] of Object.entries(r.demandErrors)) for (const [h, s] of Object.entries(e as Record<string, Spread & { real?: number; forecast?: number }>))
  console.log(`demand error ${g.padEnd(15)} after ${h.padStart(2)}q  n ${String(s.n).padStart(3)}  10/50/90% ${s.low.toFixed(2)} ${s.mid.toFixed(2)} ${s.high.toFixed(2)}  beat the forecast ${(s.above * 100).toFixed(0)}%${s.real !== undefined && s.forecast !== undefined ? `  real x${s.real.toFixed(2)} forecast x${s.forecast.toFixed(2)}` : ''}`);
