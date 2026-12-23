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
| `copy` | Folders to copy: `from` is `/org/site/path`, `to` is a path in the target site |
| `sheets` | Tabs to write. Missing tabs are created. Every key in `values` must be listed in `columns` |

`{{org}}` and `{{site}}` in sheet values become the current org and site.

Rows match on the first column. A matching row is updated, a missing row is added, and other
rows are left alone.

Images in hidden folders (such as `.hero/`) are copied when a page in the copied folder uses
them. An image that cannot be copied is listed as failed and its link is left unchanged.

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
