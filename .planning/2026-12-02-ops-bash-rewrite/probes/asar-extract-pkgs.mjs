import fs from 'node:fs';
import path from 'node:path';
import { readAsarIndex, walk, readMember } from './asar-read.js';

const asar = 'C:/Users/Sjc/AppData/Local/Programs/DeepSeek Harness/resources/app.asar';
const { header, dataStart } = readAsarIndex(asar);
const all = walk(header, '', [], null);
const prefixes = ['dsh/node_modules/@deepseek-ai/cordis/', 'dsh/node_modules/@deepseek-ai/cosmokit/'];
const root = 'pkgs';
const report = [];
for (const e of all) {
  const p = prefixes.find(pre => e.path.startsWith(pre));
  if (!p) continue;
  const rel = e.path.slice('dsh/node_modules/'.length);
  const dest = path.join(root, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, readMember(asar, e, dataStart), 'utf8');
  report.push(rel);
}
fs.writeFileSync('asar-extract-pkgs.out.txt', report.join('\n'), 'utf8');
console.log('extracted ' + report.length);
