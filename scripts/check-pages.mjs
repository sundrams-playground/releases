import {readFileSync, readdirSync, existsSync, statSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {normalizeBase} from '../shared/site-paths.mjs';
const base = normalizeBase(process.env.SITE_BASE_PATH);
const directory = path.resolve('dist');
function walk(folder) {
  return readdirSync(folder, {withFileTypes:true}).flatMap(entry => entry.isDirectory()
    ? walk(path.join(folder,entry.name)) : [path.join(folder,entry.name)]);
}
let checked=0;
for (const file of walk(directory).filter(file=>file.endsWith('.html'))) {
  const html=readFileSync(file,'utf8');
  for(const [,url] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if(!url.startsWith('/')) continue;
    assert.ok(url.startsWith(base), `${file}: ${url} escapes ${base}`);
    const relative=decodeURIComponent(url.slice(base.length).split(/[?#]/)[0]);
    const candidate=path.resolve(directory,relative || '.');
    assert.ok(candidate===directory || candidate.startsWith(`${directory}${path.sep}`),'Link escaped dist');
    assert.ok(existsSync(candidate),`${file}: missing link target ${url}`);
    if(statSync(candidate).isDirectory()) assert.ok(existsSync(path.join(candidate,'index.html')),`Missing index for ${url}`);
    checked++;
  }
}
console.log(`Verified ${checked} internal asset and page links under ${base}.`);
