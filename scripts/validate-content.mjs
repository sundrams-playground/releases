import { loadContent } from './lib/content.mjs';

try {
  const { devices, releases } = loadContent();
  console.log(`Content valid: ${devices.length} devices, ${releases.length} releases (${releases.filter(release => release.example).length} examples).`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
