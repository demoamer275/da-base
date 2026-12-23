# HOL Prep

DA app that sets up a site for a hands-on lab:

1. Writes the settings in `setupconfig.json` into the site's config sheet.
2. Copies the da-base block library into the site and repoints its links.

## Run

Open the app from the site you want to set up, not from da-base:

`https://da.live/app/{org}/{site}/tools/hol-prep`

The site must serve this code. For local development, run `npx -y @adobe/aem-cli up` and add
`?ref=local`. You need read access to the source site, and write access to the target's
content and config.

It is safe to run again. Files with the same name are overwritten and nothing is deleted.
Nothing is previewed or published.

## setupconfig.json

Read each time the app loads.

| Setting | Meaning |
|---|---|
| `api.source`, `api.target` | `version` and `endpoint` for the site copied from and the site being set up |
| `copy` | Folders or files to copy: `from` is `/org/site/path`, `to` is a path in the target site |
| `sheets` | Tabs to write. Missing tabs are created. Every key in `values` must be listed in `columns` |

`{{org}}` and `{{site}}` in sheet values become the current org and site.

Rows match on the first column. A matching row is updated, a missing row is added, and other
rows are left alone.

### Copying a single file

Include the extension in both paths. `to` is the full path of the new file, so it can also
rename it:

```json
{ "from": "/demoamer275/da-base/docs/page.html", "to": "/docs/page.html" }
```

Without an extension, `from` is treated as a folder.

### Images

Images that a copied page or sheet uses are copied too, wherever they are stored in the source
site, and their links are updated. Images outside the copied folder keep their path, so
`/media/a.png` goes to `/media/a.png` and overwrites any file already there.

An image that cannot be copied keeps its original link. Links that still point to the source
site are listed after the run with the pages that use them.
### Moving to Helix 6

Change the side that has migrated:

```json
"target": { "version": "helix6", "endpoint": "https://api.aem.live" }
```

Change both values together, because the two versions use different paths and formats.

## Tests

```
node --test "tools/hol-prep/*.test.js"
```
