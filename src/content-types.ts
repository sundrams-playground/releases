export type ReleaseStatus = 'stable' | 'beta' | 'experimental' | 'example';

export interface Device {
  id: string;
  name: string;
  manufacturer: string;
  codename: string;
}

export interface SiteConfig {
  author: string;
  url?: string;
  telegram: string;
  github: string;
}

export interface ReleaseDownload {
  label: string;
  filename: string;
  size?: string;
  url: string | null;
  md5?: string | null;
  sha256?: string | null;
}

export interface Release {
  slug: string;
  device: string;
  title: string;
  date: string | null;
  status: ReleaseStatus;
  example?: boolean;
  draft?: boolean;
  android?: string | null;
  version?: string;
  summary?: string;
  changelog: string[];
  notes: string[];
  downloads: ReleaseDownload[];
  installation?: string[];
  knownIssues?: string[];
  /** Managed by the release wizard; not displayed on the website. */
  github?: { repository: string; tag: string };
}

export interface SiteContent {
  devices: Device[];
  site: SiteConfig;
  releases: Release[];
}
