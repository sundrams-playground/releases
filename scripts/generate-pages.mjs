import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadContent } from './lib/content.mjs';
import { normalizeBase, sitePath } from '../shared/site-paths.mjs';

const root = process.cwd();
const base = normalizeBase(process.env.SITE_BASE_PATH);
const output = path.resolve(root, 'dist');
const { devices, releases, site } = await loadContent(root);
const { render } = await import(pathToFileURL(path.resolve(root, 'work/ssr/render.mjs')).href);
const template = await readFile(path.join(output, 'index.html'), 'utf8');
const rootElement = /(<section\b[^>]*\bid=["']root["'][^>]*>)\s*(<\/section>)/;
if (!rootElement.test(template)) {
  throw new Error('The built index.html must contain an empty <section id="root"></section>.');
}

function escape(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

const author = site.author || 'Sundram';
const pages = [{
  route: '/', file: 'index.html', title: `Releases · ROMs by ${author}`,
  description: `Custom ROM releases, changelogs and download files by ${author}.`,
}];

for (const device of devices) {
  pages.push({
    route: `/devices/${device.id}/`, file: `devices/${device.id}/index.html`,
    title: `${device.name} · ROMs by ${author}`,
    description: `ROM releases for ${device.name}: changelogs, installation notes and download files.`,
  });
}
for (const release of releases) {
  const device = devices.find(item => item.id === release.device);
  pages.push({
    route: `/releases/${release.slug}/`, file: `releases/${release.slug}/index.html`,
    title: `${release.title} · ${device.name} · ROMs by ${author}`,
    description: release.example
      ? `Example release page for ${device.name}. No ROM files are published on this example page.`
      : release.summary || `${release.title} for ${device.name}. Download files, checksums and changelog.`,
    noindex: Boolean(release.example),
  });
}
pages.push({
  route: '/404', file: '404.html', title: `Page not found · ROMs by ${author}`,
  description: 'This release or device page could not be found.', noindex: true,
});

for (const page of pages) {
  let html = template
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escape(page.title)}</title>`)
    .replace(/<meta\b[^>]*\bname=["']description["'][^>]*>/i,
      `<meta name="description" content="${escape(page.description)}" />`)
    .replace(rootElement, (_, opening, closing) => `${opening}${render(sitePath(page.route, base))}${closing}`);
  const metadata = [
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Releases · ROMs by ${escape(author)}" />`,
    ...(site.url ? [`<meta property="og:url" content="${escape(new URL(page.route === '/404' ? '' : page.route.replace(/^\//, ''), site.url.replace(/\/?$/, '/')).href)}" />`] : []),
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${escape(page.title)}" />`,
    `<meta name="twitter:description" content="${escape(page.description)}" />`,
    `<meta property="og:title" content="${escape(page.title)}" />`,
    `<meta property="og:description" content="${escape(page.description)}" />`,
    ...(page.noindex ? ['<meta name="robots" content="noindex, nofollow" />'] : []),
  ].join('\n    ');
  html = html.replace('</head>', `    ${metadata}\n  </head>`);
  const filename = path.resolve(output, page.file);
  if (!filename.startsWith(`${output}${path.sep}`)) throw new Error('Page path escaped dist.');
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, html);
}

console.log(`Generated ${pages.length} static pages (${devices.length} devices, ${releases.length} releases).`);
// The render bundle is build-only. Remove it after use so source checkers don't
// treat its intentionally stripped CSS imports as application source.
await unlink(path.resolve(root, 'work/ssr/render.mjs'));
