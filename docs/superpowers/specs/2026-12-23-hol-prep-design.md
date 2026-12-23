# HOL Prep - DA fullscreen app (design)

Status: approved 2026-12-23.

## Goal
Prepare a da.live site for a hands-on lab in one click:
1. Write the plugin and library settings from `setupconfig.json` into the site's config sheet.
2. Copy `/demoamer275/da-base/docs/library` into the site.

The API endpoint is configurable because sites are moving from Helix 5 (`admin.da.live`)
to Helix 6 (`api.aem.live`).

## Decisions
| Topic | Decision |
|---|---|
| Target site | The org and site in the app URL (`da.live/app/{org}/{site}/tools/hol-prep`). The site must serve this code. |
| Source access | Users have read access to `demoamer275/da-base`. |
| Existing config rows | Match on the first column in `columns`. Update that row, add missing rows, leave the rest alone. |
| Existing files | Overwrite files with the same name. Never delete. |
| Missing library content | Optional. Copy what is there; do not warn about absent files such as `templates.json`. |
| Sample JSON | Templates and Icons use `path`. `editor.path` uses `/{{org}}/{{site}}/`. |

## Approaches
1. **Read, rewrite, write each file (chosen).** Works across orgs and on both versions, and
   can fix links on the way through.
2. **DA folder copy.** Faster, but same-org only, returns 410 for Helix 6 sites, and leaves
   `blocks.json` pointing at da-base.

## API differences
| Job | `helix5` | `helix6` |
|---|---|---|
| List | `GET /list/{org}/{site}{path}`, paged by `da-continuation-token` | `GET /{org}/sites/{site}/source{path}/`; folder names end in `/` |
| Read | `GET /source/{org}/{site}{path}` | `GET /{org}/sites/{site}/source{path}` |
| Write | `PUT`, multipart `data` | `POST`, raw body with `Content-Type` |
| Config | `/config/{org}/{site}/`, multipart `config`, DA sheet JSON | `/{org}/sites/{site}/config/editor/da.json`, `{ name: rows[] }` |

Source and target are configured separately because they may migrate at different times.

## Behavior
- A site config may be missing, single-tab (`:type: sheet`) or multi-tab. All tabs survive.
- Several rows may share a key (`editor.path` allows this). Each JSON row claims its own
  existing row, identical rows first, so rerunning changes nothing.
- Links to copied files are repointed to the target. Other links to the source site are
  unchanged and listed with the pages that use them.
- The list API does not return hidden folders (`.hero/a.png`). Files in them that a copied page
  or sheet refers to are read by path and copied before the page is written.
- Images used by a copied page or sheet are copied from anywhere in the source site. Those outside
  the copied folder keep their path. If da.live has no such image it is not a failure, because it
  may be served from the code repo.
- A `copy` path with an extension is a single file; `to` is then its full new path. Without one
  it is a folder.
- A failure is reported and the remaining work continues.
- The app refuses to run against the source site.

## Out of scope
Preview and publish, copying `/data/dialogs`, deleting content.
