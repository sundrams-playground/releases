# ROMs by Sundram

Website: https://sundrams-playground.github.io/releases/

A minimal, static archive for your custom ROM releases. Built with React, Vite and Astryx. Each release is a JSON file; the build creates its download page automatically.

## Run locally

```sh
npm install
npm run dev
```

To check the content, run the tests, and create the production site:

```sh
npm run check:content
npm test
npm run build
npm run preview
```

The build generates HTML for the home page, every device and every release. Shareable release URLs work when opened directly or refreshed. The output is in `dist/`; there is no server or database to run.

## Interactive release tool

Run the wizard from Bash (Linux, macOS, WSL, or Git Bash on Windows):

```bash
bash release.sh
```

The implementation uses the project's existing Node.js runtime, so it also works directly from PowerShell with `node scripts/release.mjs` or `npm run release`.

### First-time setup

Use a GitHub repository containing this website's source. The website JSON and GitHub Release assets use the same repository. This website and its release assets live in `sundrams-playground/releases`. Clone this repository before publishing through the tool.

Install Node.js 22.13 or newer, Git, and [GitHub CLI](https://cli.github.com/). Then:

```bash
bash release.sh config
bash release.sh check
```

You do not need to run `gh auth login` yourself first. The tool checks whether GitHub CLI is already logged in and reuses that login; it only offers to log in when you are not logged in, and only offers `gh auth setup-git` when an HTTPS remote has no Git credential helper.

`bash release.sh check` (alias `doctor`) is a read-only health check. It reports your Node version (22.13 or newer is needed; older versions only get a warning), Git, whether you are already logged in to GitHub, the configured repository, branch and remote, write access, whether your checkout matches GitHub, and any unfinished publications or saved drafts.

Setup asks for `owner/repository`, the Git remote (usually `origin`), and the branch (usually `main`). It saves `.release-config.local.json`, which is ignored by Git. It never asks you to paste a token into a config file. `release.config.example.json` shows the config format.

The configured remote must point to that same GitHub repository. Before publishing, the branch must be clean, up to date with its remote, and accessible with write permission. Unrelated staged or tracked edits block publication. Local untracked build files can remain in your working folder; only the release JSON is committed.

### Create a release

```bash
bash release.sh new --files-dir ~/rom-builds
```

The wizard asks for:

1. Device from `content/devices.json`.
2. ROM name, version, Android version, date, release type and short description.
3. A stable page slug/GitHub tag, changelog, installation steps, notes and known issues.
4. A folder containing your build files. It lists regular, non-hidden files; select multiple with `1,3`, `1 3`, `1-3`, or `all`.
5. Labels such as ROM, Recovery, Boot image, Vendor boot or your own label.
6. Optional externally hosted download links.
7. A complete review before you choose whether to publish.

Local file sizes, MD5 and SHA-256 checksums are calculated automatically with streaming reads. GitHub requires each release asset to be **under 2 GiB**. Use the external-link option for larger files; supply those files' checksums yourself. Files are attached to a GitHub Release and are never committed into Git history.

New releases begin as GitHub drafts. The publisher uploads and verifies the assets, records the download URLs returned by GitHub, validates the JSON, commits/pushes that JSON, then publishes the GitHub Release. If GitHub normalizes a filename, the JSON records its returned filename and URL. Beta and experimental builds are marked as prereleases. Private GitHub repositories require readers to have repository access to download files.

Try the prompts without changing anything:

```bash
bash release.sh new --dry-run --files-dir ~/rom-builds
```

A dry run calculates checksums and prints the proposed JSON, but does not save files, upload, commit, push, or create a GitHub Release. It does not require a GitHub login. At any prompt, type `:cancel` to exit. Enter a line containing `.` to finish changelog/notes/installation lists. Use `-` to clear an optional text field while editing.

### Edit or resume

```bash
bash release.sh edit
bash release.sh edit --dry-run
bash release.sh list
bash release.sh resume your-release-slug
bash release.sh add-device
bash release.sh edit-device
bash release.sh remove-device
bash release.sh delete-release
bash release.sh doctor
```

**Review before publishing.** After the questions, the review screen lets you publish, change any single answer (including downloads) and review again, save a draft, or cancel. Nothing is uploaded until you choose to publish.

**Drafts.** If you type `:cancel` (or the terminal closes) part-way through, your text answers are saved to `.release-state/drafts/` and the next `new` or `edit` offers to continue them. Files are chosen again.

**Less typing.** For a new release the wizard can reuse the Android version, type, installation steps, notes and known issues from your previous release for that device, and it remembers the last folder you picked files from. If `$VISUAL` or `$EDITOR` is set, lists such as the changelog can be written in your editor.

**Files.** Hashing shows progress. Uploads show elapsed time (GitHub CLI reports no byte progress). The wizard warns, without blocking, about a file identical to one in an earlier release, a reused filename, or a ROM zip that is unusually small.

**Devices.** `edit-device` changes the name, manufacturer or codename; the device ID is part of page URLs and release files, so it stays fixed. `remove-device` refuses while any release still uses the device.

**Deleting.** `delete-release` removes the page (commit and push first), and only then, if you ask, deletes the GitHub release, tag and files. It can also remove a leftover GitHub release that has no page. It requires typing the slug or tag to confirm and refuses while a publication is unfinished.

Editing keeps the published device, slug and tag stable. Keep or replace text, rename labels, add files or external links, and remove links from the page. Removing a link does not delete its GitHub asset. Existing assets are never silently overwritten; give a replacement build a new filename. A manually authored release without GitHub metadata can be attached to a new GitHub Release when edited. Sample pages are excluded from the edit menu.

Interrupted publications keep a journal in ignored `.release-state/`. The error explains how to resume. Keep this folder until the release completes. Resuming continues the recorded tag and phases, including failed pushes, rather than creating a duplicate release. Do not change pending upload files; if the wizard reports a changed file or conflicting existing asset, resolve that issue before resuming. Later edits can reuse a completed journal. The `add-device` action saves a new device and can commit/push it for you.

Pushing the website JSON to `main` automatically builds and deploys this repository to GitHub Pages. The wizard prints the final website page URL; allow the Pages workflow to finish before sharing a newly added page.

## Add a release manually

1. Copy `content/release-template.example.json` into `content/releases/` using a unique filename, such as `m30s-my-rom-v1.json`.
2. Set a unique `slug` and the matching `device` ID from `content/devices.json`.
3. Fill in the release details, changelog, notes and download links.
4. Set `example` to `false` and remove `draft` or set it to `false` when the release is ready.
5. Run `npm run build`, then publish the updated `dist/` folder.

Example shape for a real release (replace the illustrative values):

```json
{
  "slug": "m30s-my-rom-v1",
  "device": "m30s",
  "title": "My ROM v1",
  "date": "2026-11-30",
  "android": "16",
  "version": "1.0",
  "status": "stable",
  "example": false,
  "summary": "A short description of this release.",
  "changelog": ["Initial release"],
  "notes": ["Clean flash required"],
  "downloads": [
    {
      "label": "ROM",
      "filename": "my-rom-v1.zip",
      "size": "1.4 GB",
      "url": "https://your-file-host.example/my-rom-v1.zip",
      "md5": null,
      "sha256": null
    }
  ]
}
```

Use `status: "stable"`, `"beta"` or `"experimental"` for releases. The starter examples use `example: true`, `status: "example"`, no real date and no working download URLs. They are visibly marked as examples. Delete their JSON files when your own releases are ready.

Set `draft: true` on work in progress. Drafts are excluded from the site and have no generated page. A normal release requires a real calendar date in `YYYY-MM-DD` format and valid HTTP or HTTPS download URLs. Slugs must be unique and use lowercase letters, numbers and single hyphens. Keep published slugs unchanged so old shared links continue to work.

Every download file is an entry in `downloads`. Add ROM, Recovery, Boot image, Vendor boot or other files as needed. `label`, `filename` and `url` identify the download; `size`, `md5` and `sha256` are optional. File sizes and checksums are entered manually from the actual uploaded file. The build checks hash formatting but does not download or hash remote files.

You can also add `installation` and `knownIssues` as arrays of plain-text paragraphs. Changelog entries, notes and other content are rendered as text, not HTML.

To compute checksums on Windows:

```powershell
Get-FileHash -LiteralPath 'C:\path\to\my-rom-v1.zip' -Algorithm MD5
Get-FileHash -LiteralPath 'C:\path\to\my-rom-v1.zip' -Algorithm SHA256
```

Copy the returned hash into the corresponding JSON field.

## Add a device

Add an object to the array in `content/devices.json`:

```json
{
  "id": "my-new-device",
  "name": "Device name",
  "manufacturer": "Manufacturer",
  "codename": "device-codename"
}
```

Then use that `id` in the release's `device` field. Its page is generated at `/devices/my-new-device/`. Each release gets `/releases/its-slug/`.

## Footer links

Edit `content/site.json` to update the author name and social links:

- Telegram: <https://t.me/sundramsprojeckts>
- GitHub: <https://github.com/xyz-sundram>

## Publish

GitHub Pages is configured through `.github/workflows/deploy-pages.yml`. Every push to `main` runs the tests, generates the static pages, checks internal links, and deploys `dist/`. You can also trigger the workflow manually in GitHub Actions.

The workflow sets `SITE_BASE_PATH=/releases/`. To test that same layout locally in Bash:

```bash
SITE_BASE_PATH=/releases/ npm run build
SITE_BASE_PATH=/releases/ node scripts/check-pages.mjs
SITE_BASE_PATH=/releases/ npm run preview
```

Open the preview's `/releases/` URL. Root hosting and a custom domain use `SITE_BASE_PATH=/` instead. Update `content/site.json`'s `url` and the workflow's base path if the hosting address changes.

Source repository: https://github.com/sundrams-playground/releases. GitHub Releases host the downloadable files; GitHub Pages hosts the website.

For another static host, deploy the contents of `dist/` with the appropriate `SITE_BASE_PATH`. Every supported device and release URL has its own `index.html`; configure the host to serve directory index files and use `404.html` for unknown paths.

To use another static host, connect this repository with `npm ci` as the install command, `npm run build` as the build command, and `dist` as the publish directory. GitHub Pages automatic deployment is already configured for this repository.
