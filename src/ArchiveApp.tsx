// The original Astryx app shell, reduced to a quiet release archive.
import { useEffect, useState, type ReactNode } from 'react';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Stack } from '@astryxdesign/core/Stack';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { List, ListItem } from '@astryxdesign/core/List';
import { Divider } from '@astryxdesign/core/Divider';
import { Banner } from '@astryxdesign/core/Banner';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Link } from '@astryxdesign/core/Link';
import { Icon } from '@astryxdesign/core/Icon';
import { Theme } from '@astryxdesign/core/theme';
import { useClipboard } from '@astryxdesign/core/hooks';
import { ArrowLeft, ChevronRight, Download, Moon, Send, Sun, Code } from 'lucide-react';
import { themes, defaultThemeSlug } from './astryx-themes';
import { devices, releases, site, deviceReleases, devicePath, releasePath, formatDate, homePath, routePath } from './content';
import type { Device, Release, ReleaseDownload } from './content-types';

function Caption({ children }: { children: ReactNode }) {
  return <Text type="supporting" color="secondary">{children}</Text>;
}

const latestOf = (id: string) => deviceReleases(id).find(release => !release.example && release.downloads.some(file => file.url));

function LatestButton({ device }: { device: Device }) {
  const latest = latestOf(device.id);
  if (!latest) return null;
  return <Button label={`Download latest: ${latest.title}`} variant="primary" size="sm" href={releasePath(latest.slug) + '#downloads'}
    icon={<Icon icon={Download} size="sm" />} />;
}

function ReleaseRows({ items }: { items: Release[] }) {
  return items.length ? <List hasDividers density="spacious" edge="flush">
    {items.map((release, index) => <ListItem key={release.slug} href={releasePath(release.slug)}
      label={<Text weight="medium">{release.title}{release.version ? ` ${release.version}` : ''}</Text>}
      description={<Text color="secondary">{[release.android ? `Android ${release.android}` : null, release.summary].filter(Boolean).join(' · ') || 'Release details and downloads'}</Text>}
      endContent={<Stack direction="horizontal" gap={3} vAlign="center">
        <Stack gap={1} hAlign="end"><Text type="supporting" color="secondary">{release.example ? 'Example' : formatDate(release.date)}</Text>{index === 0 && !release.example && <Text type="supporting" weight="medium">Latest</Text>}</Stack>
        <Icon icon={ChevronRight} size="sm" />
      </Stack>} />)}
  </List> : <Stack paddingBlock={5}><Text color="secondary">No releases yet.</Text></Stack>;
}

function DeviceSection({ device }: { device: Device }) {
  const items = deviceReleases(device.id);
  return <Stack as="section" gap={3} aria-labelledby={`device-${device.id}`}>
    <Stack direction="horizontal" hAlign="between" vAlign="center" gap={4} wrap="wrap">
      <Stack gap={1}>
        <Heading level={2} id={`device-${device.id}`}>{device.name}</Heading>
        <Caption>{device.manufacturer} · {device.codename} · {items.filter(item => !item.example).length} {items.filter(item => !item.example).length === 1 ? 'release' : 'releases'}</Caption>
      </Stack>
      <Stack direction="horizontal" gap={2} wrap="wrap">
        <LatestButton device={device} />
        <Button label={`All ${device.name} releases`} variant="secondary" size="sm" href={devicePath(device.id)} endContent={<Icon icon={ChevronRight} size="sm" />} />
      </Stack>
    </Stack>
    <Divider />
    <ReleaseRows items={items} />
  </Stack>;
}

function Home() {
  return <Stack gap={10}>
    <Stack as="header" gap={3}>
      <Heading level={1} type="display-2">Releases</Heading>
      <Text color="secondary">Custom ROMs. Release notes. Downloads.</Text>
      {devices.length > 0 && <Text color="secondary">Pick your device, then choose a release to see its downloads and install steps.</Text>}
    </Stack>
    {releases.length > 0 && releases.every(release => release.example) &&
      <Text color="secondary">Sample releases are shown below. Downloads will appear when a release is published.</Text>}
    {devices.length === 0 && <Text color="secondary">No releases yet. Check back soon.</Text>}
    {devices.map(device => <DeviceSection key={device.id} device={device} />)}
  </Stack>;
}

function DeviceView({ device }: { device: Device }) {
  return <Stack gap={8}>
    <Stack as="header" gap={3}>
      <Caption>{device.manufacturer} · {device.codename}</Caption>
      <Heading level={1} type="display-2">{device.name}</Heading>
      <Text color="secondary">Release history and downloads.</Text>
      <Stack direction="horizontal" gap={2}><LatestButton device={device} /></Stack>
    </Stack>
    <Stack gap={3}>
      <Heading level={2}>Releases</Heading>
      <Divider />
      <ReleaseRows items={deviceReleases(device.id)} />
    </Stack>
  </Stack>;
}

function CopyChecksum({ label, value, filename }: { label: string; value: string; filename: string }) {
  const { copy, isCopied } = useClipboard({ announce: `${label} copied` });
  const [failed, setFailed] = useState(false);
  return <Stack gap={1}>
    <Stack direction="horizontal" hAlign="between" vAlign="center" gap={3} wrap="wrap">
      <Stack gap={1} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <Caption>{label}</Caption>
        <Text type="code">{value}</Text>
      </Stack>
      <Stack style={{ flexShrink: 0 }}>
        <Button label={`Copy ${label} for ${filename}`} size="sm" variant="ghost"
          clickAction={async () => { setFailed(!(await copy(value))); }}>
          {isCopied ? 'Copied' : 'Copy'}
        </Button>
      </Stack>
    </Stack>
    {failed && <Caption>Copy unavailable. Select the checksum to copy it manually.</Caption>}
  </Stack>;
}

function DownloadFile({ file, example, primary }: { file: ReleaseDownload; example: boolean; primary: boolean }) {
  return <Stack gap={4} paddingBlock={5}>
    <Stack direction="horizontal" hAlign="between" vAlign="center" gap={4} wrap="wrap">
      <Stack gap={1} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <Heading level={3}>{file.label}</Heading>
        <Text type="code" color="secondary">{file.filename}</Text>
        {file.size && <Caption>{file.size}</Caption>}
      </Stack>
      <Stack gap={1} hAlign="start">
        <Button label="Download" tooltip={`Download ${file.filename}`} variant={primary ? 'primary' : 'secondary'}
          icon={<Icon icon={Download} size="sm" />}
          href={!example && file.url ? file.url : undefined} target="_blank" rel="noopener noreferrer"
          isDisabled={example || !file.url} />
        {(example || !file.url) && <Caption>Not available yet</Caption>}
      </Stack>
    </Stack>
    {file.md5 || file.sha256 ? <Collapsible trigger={<Text type="supporting" weight="medium">Checksums (MD5, SHA-256)</Text>}>
      <Stack gap={4} paddingBlock={3}>
        {file.md5 && <CopyChecksum label="MD5" value={file.md5} filename={file.filename} />}
        {file.sha256 && <CopyChecksum label="SHA-256" value={file.sha256} filename={file.filename} />}
      </Stack>
    </Collapsible> : <Caption>Checksum not supplied.</Caption>}
  </Stack>;
}

function TextList({ title, items, ordered = false, id }: { title: string; items?: string[]; ordered?: boolean; id: string }) {
  if (!items?.length) return null;
  return <Stack as="section" gap={3} aria-labelledby={id}>
    <Heading level={2} id={id}>{title}</Heading>
    <List listStyle={ordered ? 'decimal' : 'disc'} edge="flush" density="compact">
      {items.map((item, index) => <ListItem key={index} label={<Text>{item}</Text>} />)}
    </List>
  </Stack>;
}

function ReleaseView({ release, device }: { release: Release; device: Device }) {
  const first = release.downloads[0];
  return <Stack as="article" gap={8}>
    <Stack as="header" gap={5}>
      <Stack gap={3}>
        <Caption>{release.example ? 'Example release' : release.status.charAt(0).toUpperCase() + release.status.slice(1)}</Caption>
        <Heading level={1} type="display-2">{release.title}{release.version ? ` ${release.version}` : ''}</Heading>
        {release.summary && <Text color="secondary">{release.summary}</Text>}
      </Stack>
      <Stack direction="horizontal" gap={3} vAlign="center" wrap="wrap">
        {first && <Button label={release.downloads.length > 1 ? 'Go to downloads' : `Download ${first.filename}`} variant="primary" size="lg"
          icon={<Icon icon={Download} size="sm" />}
          href={release.downloads.length > 1 || release.example || !first.url ? '#downloads' : first.url}
          isDisabled={!!release.example && release.downloads.length <= 1} />}
      </Stack>
      <Stack direction="horizontal" gap={8} wrap="wrap">
        <Stack gap={1}><Caption>Device</Caption><Link href={devicePath(device.id)} color="primary" hasUnderline>{device.name}</Link></Stack>
        <Stack gap={1}><Caption>Codename</Caption><Text type="code">{device.codename}</Text></Stack>
        {release.android && <Stack gap={1}><Caption>Android</Caption><Text>{release.android}</Text></Stack>}
        <Stack gap={1}><Caption>Released</Caption><Text>{formatDate(release.date)}</Text></Stack>
      </Stack>
    </Stack>
    {!release.example && (release.status === 'experimental' || release.status === 'beta') &&
      <Banner status="warning" title={release.status === 'experimental' ? 'Experimental build' : 'Beta build'}
        description="Read the known issues and installation steps below before flashing. Flashing can wipe data, so back up first." />}
    <Stack as="nav" aria-label="On this page" direction="horizontal" gap={4} wrap="wrap">
      <Caption>Jump to:</Caption>
      <Link href="#downloads" color="primary" hasUnderline>Downloads</Link>
      {release.changelog.length > 0 && <Link href="#changelog" color="primary" hasUnderline>Changelog</Link>}
      {!!release.installation?.length && <Link href="#installation" color="primary" hasUnderline>Installation</Link>}
      {release.notes.length > 0 && <Link href="#notes" color="primary" hasUnderline>Notes</Link>}
      {!!release.knownIssues?.length && <Link href="#known-issues" color="primary" hasUnderline>Known issues</Link>}
    </Stack>
    {release.example && <Text color="secondary">This is a sample release page. Files and checksums haven’t been added; downloads are disabled.</Text>}
    <Stack as="section" gap={3} aria-labelledby="downloads">
      <Heading level={2} id="downloads">Downloads</Heading>
      <Divider />
      {release.downloads.map((file, index) => <Stack key={file.filename}>
        <DownloadFile file={file} example={!!release.example} primary={index === 0} />
        <Divider />
      </Stack>)}
    </Stack>
    <TextList id="changelog" title="Changelog" items={release.changelog} />
    <TextList id="installation" title="Installation" items={release.installation} ordered />
    <TextList id="notes" title="Notes" items={release.notes} />
    <TextList id="known-issues" title="Known issues" items={release.knownIssues} />
    <Divider />
    <Stack hAlign="start"><Button label={`Back to ${device.name}`} variant="secondary" href={devicePath(device.id)} icon={<Icon icon={ArrowLeft} size="sm" />} /></Stack>
  </Stack>;
}

export default function ArchiveApp({ path }: { path: string }) {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem('sundram-mode'); } catch { /* Optional preference. */ }
    setDark(saved ? saved === 'dark' : !!window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  }, []);
  const toggleTheme = () => setDark(previous => {
    try { localStorage.setItem('sundram-mode', previous ? 'light' : 'dark'); } catch { /* Optional preference. */ }
    return !previous;
  });
  const normalized = routePath(path).replace(/\/+$/, '') || '/';
  const release = releases.find(item => normalized === `/releases/${item.slug}`);
  const device = devices.find(item => normalized === `/devices/${item.id}` || item.id === release?.device);
  const isHome = normalized === '/';
  let content: ReactNode;
  if (release && device) content = <ReleaseView release={release} device={device} />;
  else if (device) content = <DeviceView device={device} />;
  else if (isHome) content = <Home />;
  else content = <Stack gap={4}><Heading level={1}>Page not found</Heading><Text color="secondary">This release or device couldn’t be found.</Text><Link href={homePath} color="primary" hasUnderline>Browse releases</Link></Stack>;

  return <Theme theme={themes[defaultThemeSlug]} mode={dark ? 'dark' : 'light'}>
    <AppShell variant="surface" height="auto" contentPadding={6}>
      <Stack maxWidth={760} width="100%" minHeight="calc(100dvh - 3rem)" gap={10}
        style={{ marginInline: 'auto' }}>
        <Stack as="nav" aria-label="Archive navigation" direction="horizontal" gap={3} paddingBlock={4} vAlign="center" wrap="wrap">
          {isHome ? <>
            <Text weight="medium" aria-current="page">All devices</Text>
            <Caption>Jump to:</Caption>
            {devices.map(item => <Link key={item.id} href={devicePath(item.id)} color="primary" hasUnderline>{item.name}</Link>)}
          </> : <>
            <Link href={homePath} color="primary" hasUnderline>All devices</Link>
            {device && <><Caption>/</Caption>{release ? <Link href={devicePath(device.id)} color="primary" hasUnderline>{device.name}</Link> : <Text weight="medium" aria-current="page">{device.name}</Text>}</>}
            {release && <><Caption>/</Caption><Text weight="medium" aria-current="page">{release.title}</Text></>}
          </>}
        </Stack>
        <Stack style={{ flex: 1 }}>{content}</Stack>
        <Stack as="footer" gap={4} paddingBlock={5}>
          <Divider />
          <Stack direction="horizontal" hAlign="between" vAlign="center" gap={4} wrap="wrap">
            <Caption>ROMs by {site.author}</Caption>
            <Stack direction="horizontal" gap={3} vAlign="center" wrap="wrap">
              <Button label="Telegram" variant="secondary" size="sm" href={site.telegram} target="_blank" rel="noopener noreferrer" icon={<Icon icon={Send} size="sm" />} />
              <Button label="GitHub" variant="secondary" size="sm" href={site.github} target="_blank" rel="noopener noreferrer" icon={<Icon icon={Code} size="sm" />} />
              <Button label={dark ? 'Light mode' : 'Dark mode'} isIconOnly variant="ghost" size="sm"
                icon={<Icon icon={dark ? Sun : Moon} size="sm" />} onClick={toggleTheme} />
            </Stack>
          </Stack>
        </Stack>
      </Stack>
    </AppShell>
  </Theme>;
}
