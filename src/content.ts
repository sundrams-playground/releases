import rawDevices from '../content/devices.json';
import rawSite from '../content/site.json';
import type { Device, Release, SiteConfig } from './content-types';

export const devices = rawDevices as Device[];
export const site = rawSite as SiteConfig;
const files = import.meta.glob<Release>('../content/releases/*.json', { eager: true, import: 'default' });
export const releases = Object.values(files).filter(release => !release.draft).sort((a, b) =>
  Number(!!a.example) - Number(!!b.example) || (b.date ?? '').localeCompare(a.date ?? '') || a.slug.localeCompare(b.slug));
export const deviceReleases = (id: string) => releases.filter(release => release.device === id);
export const releasePath = (slug: string) => `/releases/${slug}/`;
export const devicePath = (id: string) => `/devices/${id}/`;
export function formatDate(date: string | null) {
  if (!date) return 'Not published';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}
