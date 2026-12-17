# Sight Report Integration Demo

English · [简体中文](./README.zh-CN.md)

Everything you need to embed **Sight Report** into your own product: a **backend sample**
that keeps `appSecret` server-side and signs requests, a zero-dependency **frontend console**,
and a zero-dependency **host SDK** (`sight-report-embed.js`).

No report-engine source code, no build tooling — `npm install && npm start` and you are running.

```
Your frontend                  Your backend (backend-node here)          Sight Report
─────────────                  ────────────────────────────────          ─────────────
user opens a report  ─────▶     HMAC-SHA256 sign with appSecret
                                build embed URL (no secret inside)
   iframe.src = embedUrl  ◀──── return URL
   ├─ render      ───────────────────────────────────────────────▶  verify + render
   ├─ events      ◀──── postMessage: report:loaded / cell events ───  report page
   └─ invoke      ───── postMessage: invoke setParameters ───────▶
export / staged data / designer SSO  ──▶ same signature ─────────▶  /api/embed/*
```

## Contents

- [Screenshots](#screenshots)
- [Quick start](#quick-start)
- [Repository layout](#repository-layout)
- [Integration guide](#integration-guide)
  - [Signature rules](#signature-rules-shared-by-every-scenario)
  - [Scenario 1: embed a report](#scenario-1-embed-a-report)
  - [Scenario 2: receive report events](#scenario-2-receive-report-events)
  - [Scenario 3: call report methods from the host (SDK)](#scenario-3-call-report-methods-from-the-host-sdk)
  - [Scenario 4: discover reports](#scenario-4-discover-reports)
  - [Scenario 5: server-side export](#scenario-5-server-side-export)
  - [Scenario 6: staged (external) datasets](#scenario-6-staged-external-datasets)
  - [Scenario 7: scoped designer SSO](#scenario-7-scoped-designer-sso)
- [Demo backend endpoints](#demo-backend-endpoints)
- [Production checklist](#production-checklist)
- [Troubleshooting](#troubleshooting)
- [License](#license)

## Screenshots

**Scenario 1 · Embed a report** — scenario panel on the left, the embedded report in the middle,
the freshly signed embed URL bottom right:

![Integration console: embedding a report](docs/screenshots/console.png)

**Scenario 2 · Receive report events** — clicking a cell with a "send event" link delivers a custom
event and its payload to the host:

![Receiving report events](docs/screenshots/events.png)

**Scenario 3 · Call the report from the host** — `getState` / `getCellValue` through the SDK,
results land in the invoke pane:

![Host invoke](docs/screenshots/invoke.png)

<details>
<summary>More: discovery / staged datasets / the report itself</summary>

**Scenario 4 · Discovery**: the report tree is flattened into a clickable list; picking one writes
back to the shared `reportId`, and the raw JSON stays in the discovery pane.

![Report discovery](docs/screenshots/discover.png)

**Scenario 6 · Staged datasets**: upload rows, get a token, preview with it as `_dataIds`.

![Staged datasets](docs/screenshots/staged.png)

**The embedded report on its own** (as opened in a new window):

![Embedded report](docs/screenshots/embedded-report.png)

</details>

> About these screenshots: the console, the signing flow, and the event/invoke protocol are all
> **really running**. The report content is **sample data** rendered by a local mock report service —
> no real business data. Point the demo at your own Sight Report deployment and the middle pane
> becomes your report.

## Quick start

**Prerequisites**

1. A reachable Sight Report deployment
2. An application registered in Sight Report (**System → Third-party applications → New**)
   to obtain `appId` and `appSecret` (the secret is shown once — save it)
3. Node.js ≥ 18 (uses the built-in `fetch`)

**Run**

```bash
cd backend-node
cp .env.example .env      # fill in SIGHT_REPORT_BASE_URL / APP_ID / APP_SECRET
npm install
npm start
```

Open <http://localhost:3010/demo/>. The console is **organized by scenario**, mirroring the
integration guide below:

- A **shared context** bar on top: demo backend URL, `account` / `userName`, signature lifetime,
  `reportId`, query parameters. Every scenario uses these values, and they all go into the signature.
- A row of **scenario tabs**, one open at a time: embed → events → host invoke → discovery →
  server-side export → staged datasets → scoped designer SSO. Each one gives you a one-line goal, only the fields that
  scenario needs, its main action, **copyable code rendered from your current form values**, and the result.
- A persistent **report preview** and **inspector** on the right (event log / invoke results /
  embed URL / discovery results / request log). Tabs rather than a sidebar, so the preview keeps
  the width — it still works on a small laptop screen.

First run: click *Read config* on top → pick a report in scenario 4 → open it in scenario 1
(`⌘/Ctrl + ↵`). Scenarios are hash-routed (e.g. `#/events`), so you can share a link to one.

Windows users can double-click `start-demo.cmd`; on macOS/Linux use `./start-demo.sh`.
Docker also works: `cd backend-node && docker compose up --build`.

## Repository layout

```
backend-node/                 backend sample (Express; the only place holding appSecret)
  src/signature-service.js    ★ the signing algorithm — ~40 lines, copy it as-is
  src/report-url-service.js   ★ signed-URL assembly
  src/staged-dataset-service.js staged dataset upload / clear
  src/designer-sso-service.js scoped designer ticket issuance & capability check
  src/index.js                demo HTTP endpoints + static hosting
  requests.http               ready-to-run requests (VS Code REST Client)
frontend-static/              frontend console (plain HTML/CSS/JS, no build step)
  sight-report-embed.js       ★ host SDK, zero-dependency UMD, copy into your app
  sight-report-embed.d.ts     SDK type declarations
  index.html / app.js / styles.css
docs/integration-checklist.md handoff / integration checklist
docs/screenshots/             screenshots
```

The three starred files are what you actually move into your project; everything else exists
only to make the demo runnable.

## Integration guide

### Signature rules (shared by every scenario)

Embedding and every `/api/embed/*` call use one signature scheme, passed in the `_s` query parameter.

| Item | Rule |
| --- | --- |
| Sign content | `appId \| account \| userName \| reportId \| expireAt` (joined by `\|`) |
| Algorithm | `HMAC-SHA256(signContent, appSecret)`, lowercase hex output |
| Token body | those fields plus `signature` as JSON, then **Base64Url** encoded (no padding) |
| Placement | query parameter `_s` |
| `expireAt` | Unix seconds. 5–15 minutes for viewing; generate per open, **never cache URLs** |
| `reportId` | bind a concrete id when viewing; usually empty for discovery; **must** match `fileId` for export |

`account` / `userName` identify the currently signed-in user of *your* system. External users are
mapped to internal accounts named `ext__{appId}__{account}`.

**Node.js** (full implementation in `backend-node/src/signature-service.js`)

```js
const crypto = require('crypto')

function buildSignatureToken({ appId, appSecret, account, userName, reportId, expireAt }) {
  const signContent = [appId, account, userName, reportId || '', String(expireAt)].join('|')
  const signature = crypto.createHmac('sha256', appSecret).update(signContent, 'utf8').digest('hex')
  const payload = JSON.stringify({ appId, account, userName, reportId, expireAt, signature })
  return Buffer.from(payload, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}
```

**Java**

```java
long expireAt = System.currentTimeMillis() / 1000 + expireMinutes * 60L;
String signContent = String.join("|", appId, account, userName,
        reportId == null ? "" : reportId, String.valueOf(expireAt));

Mac mac = Mac.getInstance("HmacSHA256");
mac.init(new SecretKeySpec(appSecret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
StringBuilder hex = new StringBuilder();
for (byte b : mac.doFinal(signContent.getBytes(StandardCharsets.UTF_8))) {
    hex.append(String.format("%02x", b));
}

String payload = String.format(
        "{\"appId\":\"%s\",\"account\":\"%s\",\"userName\":\"%s\","
      + "\"reportId\":\"%s\",\"expireAt\":%d,\"signature\":\"%s\"}",
        appId, account, userName, reportId, expireAt, hex);

String s = Base64.getUrlEncoder().withoutPadding()
        .encodeToString(payload.getBytes(StandardCharsets.UTF_8));
String embedUrl = baseUrl + "/embed.html?reportId=" + reportId + "&_s=" + s;
```

**Python**

```python
import base64, hashlib, hmac, json, time

def build_signature(app_id, app_secret, account, user_name, report_id="", expire_minutes=10):
    expire_at = int(time.time()) + expire_minutes * 60
    sign_content = "|".join([app_id, account, user_name, report_id, str(expire_at)])
    signature = hmac.new(app_secret.encode(), sign_content.encode(), hashlib.sha256).hexdigest()
    payload = json.dumps({
        "appId": app_id, "account": account, "userName": user_name,
        "reportId": report_id, "expireAt": expire_at, "signature": signature,
    }, ensure_ascii=False)
    return base64.urlsafe_b64encode(payload.encode()).rstrip(b"=").decode()
```

> **`appSecret` must stay on the server.** If it reaches the browser, anyone can forge report
> access as any user.

### Two ways to authenticate

Once you have a signature there are two ways to present it — pick one per call site
(`/api/embed/**` ignores the platform login session and accepts only these two):

| Mode | How | Use for |
| --- | --- | --- |
| **A. One-shot signature** (stateless — what this demo uses) | `_s` query parameter on every request | embed URLs, discovery, server-side export. Nothing is stored server-side; it dies with the signature |
| **B. Exchange for a session** | `POST /api/embed/auth` returns a `sessionToken`; send it as the `X-Embed-Session` header | server-side code making several calls in a row, so you sign once; this is what the embed page does internally |

```http
POST /api/embed/auth
{ "signature": "<the _s value>", "reportId": "rpt_sales" }

→ { "code": 0, "data": { "sessionToken": "...", "userId": "...", "userName": "Zhang San",
      "externalAccount": "ext__erp-system__u1001", "appId": "erp-system",
      "reportId": "rpt_sales", "expireAt": 1735660800000 } }
```

- Session lifetime is the smaller of the signature lifetime and the application maximum
  (default 60, max 1440 minutes). Check it with `GET /api/embed/session/validate`,
  end it early with `POST /api/embed/session/logout`.
- Scope still applies in session mode: a signature bound to a `reportId` reaches only that report;
  an unbound one is limited by the application's report allowlist.
- **You do not need to exchange a session to embed a report** — hand the `_s` URL to the iframe
  and the page does it for you.

### Scenario 1: embed a report

```
GET {baseUrl}/embed.html?reportId={reportId}&_s={signature}
```

| Query parameter | Meaning |
| --- | --- |
| `reportId` | report id, required |
| `_s` | signature token |
| `parameters` | report query parameters, JSON-serialized then URL-encoded, e.g. `{"year":2024,"month":1}` |
| `hideToolbar` | `true` hides the toolbar (print / export / paging) |
| `showQueryForm` | `false` hides the query form |
| `viewMode` | `pagination` (default) or `all` |
| `toolbarItems` | per-button toolbar visibility, comma-separated: `-id` hides, `+id` shows; unlisted buttons follow the report setting, then the system setting (separate hidden lists for grid and document reports). E.g. `-license,-timing,-query`. IDs: `print` `continuePrint` `export` `viewMode` `zoom` `query` `resetColumnWidths` `columns` `pagination` `caliber` `timing` `license` `sheetTabs`. It only allows a button to appear — prerequisites such as print permission still apply; dashboards are unaffected |
| `toolbarButtons` | host-defined toolbar buttons: a JSON array `[{ id, text, title?, position?: 'left'\|'right', type?: 'default'\|'primary', disabled? }]`, UTF-8 then base64url encoded (Node: `Buffer.from(json).toString('base64url')`; browser: `SightReportEmbed.encodeToolbarButtons(buttons)`). Clicking one sends `report:toolbar-click` (sent directly, no subscription) with payload `{ id, parameters }` |
| `zoom` | display zoom: `fitWidth` (fit width — grid / document reports scale uniformly to exactly fill the iframe width, recalculated when the iframe resizes) or a percentage from 10 to 300 (e.g. `75`). If omitted, the viewer's last choice from the toolbar (remembered in their browser) applies, then the report's "default zoom" setting. Affects the screen only — printing and export are unchanged; independent of `hideToolbar`. Legacy `fitWidth=true` / `false` equals `zoom=fitWidth` / `zoom=100` |

> `zoom` and `setZoom` need a platform version that ships the display-zoom feature; older versions ignore the `zoom` parameter and `setZoom` returns `unknown method`.

```js
// Host frontend: the URL comes from your own backend; the browser never signs anything
const embedUrl = await fetch('/my-backend/report-embed-url?reportId=rpt_sales').then((r) => r.text())
document.getElementById('reportFrame').src = embedUrl
// or window.open(embedUrl, '_blank')
```

### Scenario 2: receive report events

The report posts messages to the host with a uniform envelope:

```ts
{ protocol: 'sight-report', name: string, payload: object,
  source: { reportId: string, cellName?: string, cid?: string }, timestamp: number }
```

Two tiers of events:

| Tier | Event | Payload |
| --- | --- | --- |
| Zero-config | `report:loaded` | `{ elapsedMs }` — first render finished, fires once |
| Zero-config | `report:error` | `{ phase: 'load'\|'query'\|'export', message }` |
| Zero-config | custom cell events | link parameters from the designer, evaluated per clicked row |
| Subscribed | `report:query` | `{ parameters }` |
| Subscribed | `report:query-done` | `{ parameters, elapsedMs, totalPages? }` — every render, including the first; `totalPages` (grid / document only) is the page count of this render |
| Subscribed | `report:view-change` | `{ currentPage, totalPages, activeSheetId?, changed: ['currentPage'\|'totalPages'\|'activeSheetId'][] }` — fires once when the current page, total pages or sheet changes (grid / document only) |
| Subscribed | `report:export` | `{ format }` — fired when the export **starts**; there is no completion event |
| Subscribed | `report:print` | `{ command }` |
| Subscribed | `report:resize` | report size changed (resize the iframe if you need to) |

**Step 1 — listen (no configuration needed)**

```js
window.addEventListener('message', (event) => {
  if (event.origin !== 'https://your-report-host') return   // verify origin
  if (event.data?.protocol !== 'sight-report') return       // verify protocol namespace
  const { name, payload, source } = event.data
  switch (name) {
    case 'report:loaded':
      console.log('ready in', payload.elapsedMs, 'ms')
      break
    case 'report:error':
      console.error('report error', payload.phase, payload.message)
      break
    case 'order-selected':        // custom cell event name from the designer
      openOrderDetail(payload.orderId)   // source.cid tells you which expanded row
      break
  }
})
```

**Step 2 (optional) — subscribe to process events**

```js
frame.contentWindow.postMessage(
  { protocol: 'sight-report', type: 'subscribe', events: ['report:query', 'report:export'] }, // or ['*']
  'https://your-report-host'
)
```

Subscribing also locks the host origin as the report's `targetOrigin` for later messages.

**Configuring custom events**: every report type has its own entry point. Event names are yours to
choose but must not start with `report:` (reserved); parameters become the payload and are evaluated
against the clicked row / copy.

| Report type | Where to configure | Payload |
| --- | --- | --- |
| grid | select a cell → Link → Add link → **Send event** | link parameters (expressions such as `A2` read the current row) |
| document | select a canvas component → Position & actions → Click link → **Send event** | same; a document's table component is an embedded grid, so configure its cells the grid way |
| dashboard | select a block → Point click / Row click / Per-column → **Send event to host**, then fill in the event name | the normalized data point `{ field, value, label, seriesName? }`, plus the whole `row` for tables |

Besides `payload`, the envelope carries `source` (locators: `cellName`/`cid` for grid, `componentId`
for document, `blockId`/`tabId` for dashboard) and `context.parameters` — the filter values in effect
when the event fired. `context` deliberately sits on the envelope rather than inside `payload`:
payload keys are chosen by the report author, so merging the two would eventually collide.

**Two dashboard specifics**: `report:loaded` fires when the first screen's blocks have finished
loading (not when the template arrives), and carries `blockCount` / `failedCount`;
`report:query` / `query-done` carry `trigger: 'user' | 'auto'`, so scheduled refreshes are
distinguishable from user actions.

### Scenario 3: call report methods from the host (SDK)

The reverse direction uses the same channel: request
`{ protocol:'sight-report', type:'invoke', id, method, args }`, response
`{ ..., type:'invoke-result', id, ok, data|error }`.

Use `frontend-static/sight-report-embed.js` (zero-dependency UMD, ships with `.d.ts`) and you
never touch the protocol directly:

```js
const report = SightReportEmbed.mount('#reportBox', {
  getEmbedUrl: () => fetch('/my-backend/embed-url').then((r) => r.text())
})

await report.ready()                          // loaded event, with a getState poll as fallback
report.on('report:query-done', (e) => console.log(e.payload.elapsedMs, e.payload.totalPages))
await report.setParameters({ year: 2025 })    // merge parameters and re-query (awaits completion)
const state = await report.getState()         // check state.fileType first, then pick your methods
const p = await report.getParameters(['year']) // read parameters in effect (omit names for all)
const cell = await report.getCellValue('C4')  // rendered cell text (grid only)
await report.export('excel')                  // resolves on accept — there is no completion event to wait for
const file = await report.getExportFile('pdf') // file content, no download: { blob, fileName, size }
await report.reload()                          // fetch a fresh signed URL and reload
```

With an existing iframe element use `SightReportEmbed.connect(iframeEl)`.

| Method | Notes |
| --- | --- |
| `setParameters(params, { query })` | merges parameters; re-queries unless `query === false` |
| `query()` / `reset()` | re-run query / reset parameters |
| `export(format)` / `print(command)` | resolve on accept; completion arrives as an event |
| `getExportFile(format, { maxBytes, timeoutMs, pages })` | resolves with `{ blob, fileName, contentType, size, format }` once the file is in hand — the same file the toolbar export produces. See "Getting the file content" below |
| `getParameters(names?, { raw })` | read parameters. Omit `names` for all; keys that don't exist are absent from the result. `raw` only differs on dashboards (the default is the **effective** value, including expanded date ranges and cross-filters) |
| `getState()` | check `fileType` first: grid / document return parameters, variables, paging, sheet and zoom (`zoom` = setting, `scale` = actual factor); dashboard returns the active tab, cross-filter and last-updated time |
| `setZoom(zoom)` | display zoom: `'fitWidth'` or a percentage (`75` / `'75%'`); same state as the toolbar zoom dropdown, works even when the toolbar is hidden — **grid / document** |
| `setSheet(sheetId)` | switch sheet (tab) — **grid only** |
| `getCellValue(name)` / `getCellValues(name)` | rendered cell text (first / all matches) — **grid only** |
| `setTab(tabId)` / `getTabs()` | switch dashboard tab — **dashboard only** |
| `invoke(method, ...args)` | generic call, so protocol additions need no SDK upgrade |

**Not every method exists on every report type.** Unsupported ones reject explicitly with `ok:false`
and an `error` starting with `unsupported:` — they never silently succeed. Check
`getState().fileType` first and pick accordingly.
Write methods return `not-ready` before the first render completes; the SDK subscribes to process
events for you. If your host is a Vue app that can import the report component, the component
channel (`<ReportView ref="reportRef" :file-id="reportId" @report-event="onReportEvent" />`)
needs no subscription and exposes methods through `ref`.

#### Getting the file content (remote printing / archiving / upload)

When the report is already shown in the iframe and the host also needs the file itself, use
`getExportFile`. **Your backend does not need to sign again or proxy the file**: the report page
requests the export with its own embed session and hands the Blob back over `postMessage`.

```js
const file = await report.getExportFile('pdf', { maxBytes: 50 * 1024 * 1024 })
// file = { blob, fileName: 'sales.pdf', contentType: 'application/pdf', size: 482113, format: 'pdf' }
await fetch('/my-backend/remote-print', { method: 'POST', body: file.blob })
```

- **Same file as the toolbar export**: the format argument is the export menu's command name —
  `pdf` (all), `pdfCurrent` (current page), `pdfCurrentSheet` (current sheet only on multi-sheet
  reports), and likewise for `word` / `excel` / `csv` / `ofd`. Parameters come from the last
  submitted query, so unsubmitted form edits don't leak in.
- **Not available on dashboards or data walls** (`unsupported:`; a dashboard's `export('pdf')` is a
  client-side page capture with no server file). Large-query detail Excel runs as an async task and
  is `unsupported:` here too — use `export('excel')`.

**Large files**:

| Concern | Handling |
| --- | --- |
| Transfer | The report side uses `response.blob()`; posting a Blob passes a reference and **copies no bytes**. Browsers may keep large Blobs on disk |
| Memory cap | `maxBytes` defaults to **100 MB**, `0` for no limit. `Content-Length` is checked first and the download is **aborted** if over the cap, without reading it into memory; chunked responses with no length are checked after reading |
| Timeout | `timeoutMs` defaults to **120 s** (ordinary invokes use 30 s). On expiry the report side aborts the request and rejects with `timeout:` |
| Concurrency | One `getExportFile` at a time per report; a second call rejects with `busy:` — parallel large exports double memory on both sides |
| Server | PDF / Word are generated **synchronously**, so a huge report can be slow to the first byte; leave enough gateway timeout, or narrow the parameters / fetch page by page (`pdfCurrent`) |
| Forwarding | Pass the Blob straight as a `fetch` `body`; don't convert to base64 — that adds a third in size and loads the whole thing into memory |

Every failure rejects with an `error.message` prefix you can branch on: `too-large:` / `timeout:` /
`busy:` / `unsupported:` / `session-expired:` (session expired and automatic renewal failed —
`reload()` and retry) / `export-failed:` / `invalid format:` / `not-ready`.

> Requires a Sight Report version that includes `getExportFile` (older versions reply `unknown method: getExportFile`).

### Scenario 4: discover reports

Let users pick a report first, then open it:

```
GET {baseUrl}/api/embed/report/type-tree?_s={signature}&fileType=grid
GET {baseUrl}/api/embed/report/tag-list?_s={signature}&tag=monthly
```

- `fileType`: `grid` / `document` / `datawall` / `mobile`
- Leave `reportId` **empty** in the signature to get everything the application may access
- With an application report allowlist configured, both endpoints are filtered automatically

#### Selected pages (reprint a few pages)

```js
await report.print({ pages: '1,5,8' })                          // print pages 1, 5 and 8 only (printer / copies still apply)
const part = await report.getExportFile('pdf', { pages: '1-3,8' }) // PDF of just those pages
```

- Accepts `'1,5,8'`, `'1-3,8'` or an array `[1, 5, 8]`; pages are 1-based as shown in the report, merged in ascending order without duplicates.
- Headers, footers, watermarks and page numbers ("page 5 of 20") keep the original page numbers.
- PDF only: `getExportFile` takes `pdf` / `pdfCurrentSheet`; `print` can't be combined with a `*Current` command.
- A page past the last one rejects with `invalid-argument: …` rather than printing a different page; continuous-feed documents reject with `unsupported:`.
- `report:print` / `report:print-done` echo `selectedPages`.
- Server side without opening the page: `/api/embed/export/pdf?…&pages=1%2C5%2C8`.
- Needs a platform version with selected-page support; older versions ignore `pages` and print / return every page.

### Scenario 5: server-side export

Fetch the file bytes on your server — for downloads, archiving, email, scheduled jobs:

```
GET {baseUrl}/api/embed/export/{pdf|excel|word|csv|ofd}?fileId={reportId}&_s={signature}
```

| Query parameter | Meaning |
| --- | --- |
| `fileId` | report id — **must exactly match `reportId` in the signature** |
| `parameters` | report query parameters (JSON text) |
| `fileName` | optional output file name |
| `pageIndex` | optional, export a single page |
| `sheetId` | optional, pick a sheet in multi-sheet reports |

Use a 5–15 minute lifetime. An empty `reportId` in the signature is rejected by the server.

Large Excel exports run as an async task: `POST /api/embed/export/excel` to create it →
`GET /api/embed/export/excel/task/{taskId}` to poll →
`GET /api/embed/export/excel/download/{taskId}` to download.

> `/api/embed/**` is rate limited: 120 requests per minute per IP, then 429. Throttle bulk exports.

### Scenario 6: staged (external) datasets

When a report uses an *external dataset*, your system pushes the rows instead of the report
querying a database:

1. **Upload** — `POST /api/embed/staged-dataset/set` with `signature` / `reportId` / `datasets`, returns a `token`
2. **Use** — add `"_dataIds": "<token>"` to `parameters` when building the embed URL or exporting
3. **Clear (optional)** — `POST /api/embed/staged-dataset/clear` with `signature` / `token`

```json
POST /api/embed/staged-dataset/set
{
  "signature": "<signature token>",
  "reportId": "rpt_sales",
  "datasets": {
    "orders": [
      { "orderId": "ORD-001", "product": "Widget A", "quantity": 10, "price": 99.5 },
      { "orderId": "ORD-002", "product": "Widget B", "quantity": 5, "price": 149 }
    ]
  }
}

→ { "code": 0, "data": { "token": "a1b2c3d4", "datasetNames": ["orders"] } }
```

- Multiple datasets per request share one token; every `/set` creates a new token — **no appending**
- Data is kept for **24 hours** by default, payload limit **5 MB**
- The report must already define an *external dataset* with its field structure

### Scenario 7: scoped designer SSO

Let users open a **scoped report designer** from your app without logging into the Sight Report
console (admin, user-management, and datasource menus are hidden, and editing is restricted to the
app's configured directories / allowlist):

1. **Prerequisites** — in Sight Report **System → Third-party applications**, enable
   *Allow Designer SSO* (`allowDesignerSso`) and configure at least one *Authorized Directory* or
   *Report Allowlist*
2. **Issue ticket (backend)** — call `POST /api/embed/app/designer-ticket` with a signature to get
   a one-time `launchPath` (`/app-launch?ticket=st_...`)
3. **Launch (frontend SDK)** — call `SightReportEmbed.openDesigner({ target: 'window', getLaunchUrl })`
   to open `{baseUrl}{launchPath}`

```js
// ① Backend: issue a 30-second one-time launch ticket (leave reportId empty for scoped report management)
const resp = await fetch(`${baseUrl}/api/embed/app/designer-ticket`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ signature: _s, reportId: 'rpt_sales', stagedToken })
}).then((r) => r.json())

const launchUrl = `${baseUrl}${resp.data.launchPath}` // /app-launch?ticket=st_...

// ② Frontend SDK: target: 'window' is recommended (opens a blank tab synchronously inside the click gesture)
await SightReportEmbed.openDesigner({
  target: 'window',
  getLaunchUrl: () =>
    fetch('/my-backend/designer-launch-url', { method: 'POST' })
      .then((r) => r.json())
      .then((d) => d.launchUrl)
})
```

- **30-second single-use ticket**: visiting `{launchUrl}` immediately strips `ticket` from the
  address bar, exchanges it for a scoped session, and redirects to `/report-design/{reportId}` (or
  `/report-management`)
- **Tab-isolated session**: the scoped designer session lives only in that tab's `sessionStorage`
  and does not overwrite logins in other tabs
- **Staged dataset preview**: pass an optional `stagedToken` from Scenario 6 when issuing the
  ticket so designer Preview automatically pre-fills `_dataIds`
- **Capability probe**: `GET /api/embed/app/capabilities?_s={signature}` returns `designerSso`,
  `sqlDataset`, and the configured `managedDirs`

## Demo backend endpoints

These belong to **this sample backend** (what the console calls), not to the report system's
public contract. Rename them freely in your own project.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | liveness |
| GET | `/api/demo/config` | non-secret config + upstream reachability probe |
| POST | `/api/demo/embed-url` | build a signed embed URL |
| GET | `/api/demo/report/type-tree` | proxy the report tree |
| GET | `/api/demo/report/tag-list` | proxy the tag list |
| GET | `/api/demo/export/:format` | proxy export (pdf / excel / word / csv) |
| POST | `/api/demo/staged-dataset/set` | upload staged datasets |
| POST | `/api/demo/staged-dataset/clear` | clear by token |
| POST | `/api/demo/staged-dataset/embed-url` | signed embed URL with `_dataIds` injected |
| GET | `/api/demo/app/capabilities` | probe app capabilities & managed directories |
| POST | `/api/demo/designer-ticket` | issue a one-time scoped designer launch ticket |
| GET | `/demo/` | serve the frontend console |

Field-level docs: [`backend-node/README.md`](./backend-node/README.md).
Runnable requests: [`backend-node/requests.http`](./backend-node/requests.http).

## Production checklist

- [ ] `appSecret` exists only server-side — not in any frontend bundle, log, or browser-readable response
- [ ] Embed URLs are generated per open, live 5–15 minutes, and are never persisted or cached
- [ ] The host validates both `event.origin` and `data.protocol` when handling `message`
- [ ] A report allowlist is configured for the application in Sight Report
- [ ] `account` is the real signed-in user, not a hardcoded shared account
- [ ] For exports, the signature `reportId` equals `fileId` and is not empty
- [ ] For designer SSO, authorized directories or report allowlist are configured, and launch tickets are generated on demand and consumed once within 30 seconds
- [ ] This demo backend does not go to production — move the signing logic into your own service

Full checklist: [`docs/integration-checklist.md`](./docs/integration-checklist.md).

## Troubleshooting

| Symptom | Check first |
| --- | --- |
| Console header shows *disconnected* | demo backend not started, or wrong backend URL in the form |
| *Backend up, report server unreachable* | wrong `SIGHT_REPORT_BASE_URL`, blocked port, or network segment |
| 401 / 403 when opening a report | `appId`/`appSecret` mismatch, expired signature, `reportId` not allowlisted |
| Page opens but the report is blank | `reportId` does not exist, or the query returned nothing — read `report:error` in the event log |
| Discovery returns empty | `tag` must match exactly, `fileType` must match the report type, allowlist may filter it out |
| Export fails | signature `reportId` differs from `fileId`, or `parameters` is not valid JSON |
| `report:query` never arrives | process events require `subscribe`; only `report:loaded` is zero-config |
| No events at all | the `event.origin` check uses the wrong report host |
| Designer SSO fails | *Allow Designer SSO* is disabled, no managed dir/allowlist is configured, or the 30s one-time ticket expired / was opened twice |

## License

MIT — see [LICENSE](./LICENSE). Copy the sample code into your own project freely.
