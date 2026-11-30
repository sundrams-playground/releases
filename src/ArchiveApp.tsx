// The original Astryx app shell, reduced to a quiet release archive.
import { useEffect, useState, type ReactNode } from 'react';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Stack } from '@astryxdesign/core/Stack';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { List, ListItem } from '@astryxdesign/core/List';
import { Divider } from '@astryxdesign/core/Divider';
import { Link } from '@astryxdesign/core/Link';
import { Icon } from '@astryxdesign/core/Icon';
import { Theme } from '@astryxdesign/core/theme';
import { useClipboard } from '@astryxdesign/core/hooks';
import { Moon, Sun } from 'lucide-react';
import { themes, defaultThemeSlug } from './astryx-themes';
import { devices, releases, site, deviceReleases, devicePath, releasePath, formatDate, homePath, routePath } from './content';
import type { Device, Release, ReleaseDownload } from './content-types';

function Caption({ children }: { children: ReactNode }) {
  return <Text type="supporting" color="secondary">{children}</Text>;
}

function ReleaseRows({ items }: { items: Release[] }) {
  return items.length ? <List hasDividers density="spacious" edge="flush">
    {items.map(release => <ListItem key={release.slug} href={releasePath(release.slug)}
      label={<Text weight="medium">{release.title}{release.version ? ` ${release.version}` : ''}</Text>}
      description={<Text color="secondary">{[release.android ? `Android ${release.android}` : null, release.summary].filter(Boolean).join(' · ') || 'Release details and downloads'}</Text>}
      endContent={<Stack gap={1} hAlign="end"><Text type="supporting" color="secondary">{release.example ? 'Example' : formatDate(release.date)}</Text><Text type="supporting" color="secondary">View release</Text></Stack>} />)}
  </List> : <Stack paddingBlock={5}><Text color="secondary">No releases yet.</Text></Stack>;
}

function DeviceSection({ device }: { device: Device }) {
  const items = deviceReleases(device.id);
  return <Stack as="section" gap={3} aria-labelledby={`device-${device.id}`}>
    <Stack direction="horizontal" hAlign="between" vAlign="center" gap={4} wrap="wrap">
      <Stack gap={1}>
        <Heading level={2} id={`device-${device.id}`}><Link href={devicePath(device.id)} color="primary" type="inherit">{device.name}</Link></Heading>
        <Caption>{device.manufacturer} · {device.codename}</Caption>
      </Stack>
      <Caption>{items.filter(item => !item.example).length} {items.filter(item => !item.example).length === 1 ? 'release' : 'releases'}</Caption>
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
    </Stack>
    {releases.length > 0 && releases.every(release => release.example) &&
      <Text color="secondary">Sample releases are shown below. Downloads will appear when a release is published.</Text>}
    {devices.map(device => <DeviceSection key={device.id} device={device} />)}
  </Stack>;
}

function DeviceView({ device }: { device: Device }) {
  return <Stack gap={8}>
    <Stack as="header" gap={3}>
      <Caption>{device.manufacturer} · {device.codename}</Caption>
      <Heading level={1} type="display-2">{device.name}</Heading>
      <Text color="secondary">Release history and downloads.</Text>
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
    <Stack direction="horizontal" hAlign="between" vAlign="center" gap={3}>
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
      <Button label={`Download ${file.label}`} variant={primary ? 'primary' : 'secondary'}
        href={!example && file.url ? file.url : undefined} target="_blank" rel="noopener noreferrer"
        isDisabled={example || !file.url} />
    </Stack>
    {file.md5 && <CopyChecksum label="MD5" value={file.md5} filename={file.filename} />}
    {file.sha256 && <CopyChecksum label="SHA-256" value={file.sha256} filename={file.filename} />}
    {!file.md5 && !file.sha256 && <Caption>Checksum not supplied.</Caption>}
  </Stack>;
}

function TextList({ title, items, ordered = false }: { title: string; items?: string[]; ordered?: boolean }) {
  if (!items?.length) return null;
  return <Stack as="section" gap={3}>
    <Heading level={2}>{title}</Heading>
    <List listStyle={ordered ? 'decimal' : 'disc'} edge="flush" density="compact">
      {items.map((item, index) => <ListItem key={index} label={<Text>{item}</Text>} />)}
    </List>
  </Stack>;
}

function ReleaseView({ release, device }: { release: Release; device: Device }) {
  const { copy, isCopied } = useClipboard({ announce: 'Release link copied' });
  const [shareFailed, setShareFailed] = useState(false);
  return <Stack as="article" gap={8}>
    <Stack as="header" gap={5}>
      <Stack gap={3}>
        <Caption>{release.example ? 'Example release' : release.status.charAt(0).toUpperCase() + release.status.slice(1)}</Caption>
        <Heading level={1} type="display-2">{release.title}{release.version ? ` ${release.version}` : ''}</Heading>
        {release.summary && <Text color="secondary">{release.summary}</Text>}
      </Stack>
      <Stack direction="horizontal" gap={8} wrap="wrap">
        <Stack gap={1}><Caption>Device</Caption><Link href={devicePath(device.id)} color="primary" hasUnderline>{device.name}</Link></Stack>
        <Stack gap={1}><Caption>Codename</Caption><Text type="code">{device.codename}</Text></Stack>
        {release.android && <Stack gap={1}><Caption>Android</Caption><Text>{release.android}</Text></Stack>}
        <Stack gap={1}><Caption>Released</Caption><Text>{formatDate(release.date)}</Text></Stack>
      </Stack>
    </Stack>
    {release.example && <Text color="secondary">This is a sample release page. Files and checksums haven’t been added; downloads are disabled.</Text>}
    <Stack as="section" gap={3} aria-labelledby="downloads-heading">
      <Heading level={2} id="downloads-heading">Downloads</Heading>
      <Divider />
      {release.downloads.map((file, index) => <Stack key={file.filename}>
        <DownloadFile file={file} example={!!release.example} primary={index === 0} />
        <Divider />
      </Stack>)}
    </Stack>
    <TextList title="Changelog" items={release.changelog} />
    <TextList title="Installation" items={release.installation} ordered />
    <TextList title="Notes" items={release.notes} />
    <TextList title="Known issues" items={release.knownIssues} />
    <Stack gap={2} hAlign="start">
      <Button label={isCopied ? 'Link copied' : 'Copy release link'} variant="secondary"
        clickAction={async () => { setShareFailed(!(await copy(new URL(releasePath(release.slug), window.location.origin).href))); }} />
      {shareFailed && <Caption>Copy the page address from your browser to share this release.</Caption>}
    </Stack>
  </Stack>;
}

export default function ArchiveApp({ path }: { path: string }) {
  const [dark, setDark] = useState(false);
  useEffect(() => { try { setDark(localStorage.getItem('sundram-mode') === 'dark'); } catch { /* Optional preference. */ } }, []);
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
        <Stack as="nav" aria-label="Archive navigation" direction="horizontal" gap={4} paddingBlock={4} vAlign="center" wrap="wrap">
          <Link href={homePath} color={isHome ? 'primary' : 'secondary'} hasUnderline={isHome}>All devices</Link>
          {isHome ? devices.map(item => <Link key={item.id} href={devicePath(item.id)} color="secondary">{item.name}</Link>) :
            device && <><Caption>/</Caption><Link href={devicePath(device.id)} color={release ? 'secondary' : 'primary'} hasUnderline={!release}>{device.name}</Link>{release && <><Caption>/</Caption><Caption>Release</Caption></>}</>}
        </Stack>
        <Stack style={{ flex: 1 }}>{content}</Stack>
        <Stack as="footer" gap={4} paddingBlock={5}>
          <Divider />
          <Stack direction="horizontal" hAlign="between" vAlign="center" gap={4} wrap="wrap">
            <Caption>ROMs by {site.author}</Caption>
            <Stack direction="horizontal" gap={5} vAlign="center">
              <Link href={site.telegram} target="_blank" rel="noopener noreferrer" color="secondary">Telegram</Link>
              <Link href={site.github} target="_blank" rel="noopener noreferrer" color="secondary">GitHub</Link>
              <Button label={dark ? 'Light mode' : 'Dark mode'} isIconOnly variant="ghost" size="sm"
                icon={<Icon icon={dark ? Sun : Moon} size="sm" />} onClick={toggleTheme} />
            </Stack>
          </Stack>
        </Stack>
      </Stack>
    </AppShell>
  </Theme>;
}
