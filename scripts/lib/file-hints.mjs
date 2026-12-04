const MiB = 1024 * 1024;

export function guessLabel(filename) {
  const lower = filename.toLowerCase();
  if (lower.includes('vendor_boot')) return 'Vendor boot';
  if (lower.includes('init_boot')) return 'Init boot';
  if (lower.includes('vbmeta')) return 'vbmeta';
  if (lower.includes('dtbo')) return 'DTBO';
  if (/recovery|twrp|orangefox|ofox|pbrp/.test(lower)) return 'Recovery';
  if (lower.includes('boot') && lower.endsWith('.img')) return 'Boot image';
  if (lower.endsWith('.zip')) return 'ROM';
  return 'Additional file';
}

/**
 * Plain-language warnings about a file picked for upload. They never block; the
 * user decides. `releases` are the other published releases of this site.
 */
export function fileWarnings({ filename, sizeBytes, sha256 }, label, releases, currentSlug = '') {
  const warnings = [];
  for (const release of releases.filter(item => item.slug !== currentSlug && !item.example)) {
    for (const download of release.downloads ?? []) {
      if (sha256 && download.sha256 === sha256) warnings.push(`Identical to ${download.filename} in "${release.title}". Is this the new build?`);
      else if (download.filename === filename) warnings.push(`"${release.title}" already has a file named ${filename}. Include the version or date in the name so builds are easy to tell apart.`);
    }
  }
  if (label === 'ROM' && filename.toLowerCase().endsWith('.zip') && sizeBytes < 100 * MiB) warnings.push(`Only ${(sizeBytes / MiB).toFixed(1)} MiB, which is small for a ROM zip. Check it is the full build.`);
  if (label === 'Recovery' && sizeBytes > 200 * MiB) warnings.push('Very large for a recovery image. Check it is the right file.');
  return [...new Set(warnings)];
}
