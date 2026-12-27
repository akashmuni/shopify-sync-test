import { writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { play, FAULTS, VERSIONS } from './run.mjs';
const SEEDS = 20;

// Each fault runs in its own thread, four at a time.
if (!isMainThread) {
  const row = { fault: workerData }, all = [];
  for (const v of Object.keys(VERSIONS)) {
    row[v] = await play(v, workerData, { http: true });
    const runs = [];
    for (let s = 1; s <= SEEDS; s++) runs.push(await play(v, workerData, { seed: s }));
    all.push(...runs);
    row[v].seedsRight = runs.filter((x) => !x.unitsOff).length;
    row[v].worstMinutes = Math.max(...runs.map((x) => x.longestWrongMinutes));
  }
  parentPort.postMessage({ row, all });
  process.exit(0);
}
const names = Object.keys(FAULTS), got = {}, waiting = [...names];
await Promise.all(Array.from({ length: 4 }, async () => {
  while (waiting.length) {
    const name = waiting.shift();
    got[name] = await new Promise((ok, no) => new Worker(new URL(import.meta.url), { workerData: name }).once('message', ok).once('error', no));
  }
}));
const table = names.map((n) => got[n].row), all = names.flatMap((n) => got[n].all);
const cell = (x) => x.unitsOff ? `${x.wrongProducts} of 12 wrong, ${x.unitsOff} units` : 'All right';
const md = ['| What goes wrong | ' + Object.values(VERSIONS).join(' | ') + ' |', '|---|---|---|---|---|', ...table.map((r) => `| ${FAULTS[r.fault].name} | ${Object.keys(VERSIONS).map((v) => cell(r[v])).join(' | ')} |`)].join('\n');
const md2 = ['| What goes wrong | ' + Object.values(VERSIONS).map((v) => v + ', right at the end').join(' | ') + ' | Careful, longest time wrong |', '|---|---|---|---|---|---|', ...table.map((r) => `| ${FAULTS[r.fault].name} | ${Object.keys(VERSIONS).map((v) => `${r[v].seedsRight} of ${SEEDS}`).join(' | ')} | ${r.careful.worstMinutes} min |`)].join('\n');
writeFileSync(new URL('../RESULTS.md', import.meta.url), `# Results\n\nMade by \`npm start\`. Stock at the end of one run of 200 order changes over 12 products, sent over HTTP:\n\n${md}\n\nThe same test with ${SEEDS} other sets of orders:\n\n${md2}\n`);
writeFileSync(new URL('../results.json', import.meta.url), JSON.stringify({ table, runs: all }, null, 1) + '\n');
console.log(md + '\n\n' + md2);
