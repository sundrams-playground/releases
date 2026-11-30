import rawDevices from '../content/devices.json';
import rawSite from '../content/site.json';
import type { Device, Release, SiteConfig } from './content-types';
import { sitePath, appPath } from '../shared/site-paths.mjs';

export const devices = rawDevices as Device[];
export const site = rawSite as SiteConfig;
const files = import.meta.glob<Release>('../content/releases/*.json', { eager: true, import: 'default' });
export const releases = Object.values(files).filter(release => !release.draft).sort((a, b) =>
  Number(!!a.example) - Number(!!b.example) || (b.date ?? '').localeCompare(a.date ?? '') || a.slug.localeCompare(b.slug));
export const deviceReleases = (id: string) => releases.filter(release => release.device === id);
const base = import.meta.env.BASE_URL;
export const homePath = sitePath('/', base);
export const releasePath = (slug: string) => sitePath(`/releases/${slug}/`, base);
export const devicePath = (id: string) => sitePath(`/devices/${id}/`, base);
export const routePath = (pathname: string) => appPath(pathname, base);
export function formatDate(date: string | null) {
  if (!date) return 'Not published';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}
