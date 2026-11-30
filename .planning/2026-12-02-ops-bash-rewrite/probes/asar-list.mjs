import fs from 'node:fs';
import { readAsarIndex, walk } from './asar-read.js';
const asar = 'C:/Users/Sjc/AppData/Local/Programs/DeepSeek Harness/resources/app.asar';
const out = [];
try {
  const { header, dataStart, fileSize } = readAsarIndex(asar);
  const all = walk(header, '', [], null);
  out.push('dataStart=' + dataStart + ' fileSize=' + fileSize + ' entries=' + all.length);
  const want = all.filter(e => /(^|\/)cordis\//.test(e.path) || /dsh-subprocess/.test(e.path) || /\/dsh-tools\//.test(e.path));
  out.push('matched=' + want.length);
  for (const e of want.slice(0, 120)) out.push(e.path + '  ' + e.size);
} catch (err) {
  out.push('ERROR ' + (err && err.message ? err.message.slice(0, 300) : String(err)));
}
fs.writeFileSync('asar-list.out.txt', out.join('\n'), 'utf8');
console.log('written ' + out.length + ' lines');
