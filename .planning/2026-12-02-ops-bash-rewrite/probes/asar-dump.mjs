import fs from 'node:fs';
import path from 'node:path';
import { readAsarIndex, walk, readMember } from './asar-read.js';

const asar = 'C:/Users/Sjc/AppData/Local/Programs/DeepSeek Harness/resources/app.asar';
const { header, dataStart } = readAsarIndex(asar);
const all = walk(header, '', [], null);
const listFile = 'asar-index.out.txt';
fs.writeFileSync(listFile, all.map(e => e.path + '\t' + e.size).join('\n'), 'utf8');

const targets = process.argv.slice(2);
const outDir = 'kernel';
fs.mkdirSync(outDir, { recursive: true });
const report = [];
for (const t of targets) {
  const rec = all.find(e => e.path === t);
  if (!rec) { report.push('MISSING ' + t); continue; }
  const text = readMember(asar, rec, dataStart);
  const dest = path.join(outDir, t.replace(/^dsh\/node_modules\//, '').replace(/[\\/]/g, '__'));
  fs.writeFileSync(dest, text, 'utf8');
  report.push('OK ' + t + ' -> ' + dest + ' (' + text.length + ' chars)');
}
fs.writeFileSync('asar-dump.out.txt', report.join('\n'), 'utf8');
console.log('done ' + report.length);
