# sheets-crm-mcp

A small remote MCP server that lets Claude use a Google Sheet as a simple CRM.

Add it to claude.ai as a custom connector, and Claude can:

| Tool | What it does |
|---|---|
| `search_contacts` | Searches every column (name, email, company, ...) case-insensitively. Read-only. |
| `add_contact` | Appends **one** new row. Column names come from the sheet's header row. Rejects duplicate emails. |

There is **no update or delete tool**, and the code only ever calls the Sheets API's `values.get` and `values.append`. Claude cannot change or remove existing rows, and it cannot do bulk edits.

## Security design

- **No keys in the code.** The Google service-account key and the server secret are read from environment variables, set in the hosting dashboard. `.env` is git-ignored.
- **Secret URL.** The MCP endpoint is `/mcp/<MCP_SECRET>`. Anyone without the secret gets a 404. The secret is compared in constant time and must be at least 24 characters.
- **Append-only by construction.** No code path exists for update or delete.
- **Formula injection blocked.** Rows are written with `valueInputOption: RAW`, so input such as `=IMPORTXML(...)` is stored as plain text and never runs as a formula.
- **Input limits.** Fields are trimmed, capped at 500 characters, and control characters are stripped. Unknown column names are rejected.
- **Least access.** The service account is shared on one sheet only, not the whole Drive.

Upgrade path: for multi-user setups, replace the secret URL with OAuth, which claude.ai custom connectors also support.

## Setup

### 1. Prepare the sheet

Row 1 must hold the column names, for example:

```
Name | Email | Phone | Company | Notes
```

Name the tab `Contacts` (or set `SHEET_NAME`). The sheet ID is the long part of its URL:
`https://docs.google.com/spreadsheets/d/<SHEET_ID>/edit`

### 2. Create a Google service account

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and create a project.
2. **APIs & Services > Library**: enable the **Google Sheets API**.
3. **IAM & Admin > Service Accounts**: create a service account (no roles needed).
4. Open it, go to **Keys > Add key > JSON**. A key file downloads. Keep it private.
5. Share the sheet with the service account's email (`...@...iam.gserviceaccount.com`) as **Editor**. Editor access is needed to append rows.

### 3. Deploy (Render, free tier)

1. Push this repo to GitHub (the key file must **not** be in it).
2. On [render.com](https://render.com): **New > Blueprint** and pick the repo. `render.yaml` sets up everything.
3. Fill in the environment variables:

| Variable | Value |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` | The key file's contents, raw or base64 (`base64 -i key.json`) |
| `SHEET_ID` | From the sheet URL |
| `SHEET_NAME` | Tab name, default `Contacts` |
| `MCP_SECRET` | A long random string: `openssl rand -hex 24` |

Render's free tier sleeps after inactivity, so the first call after a pause can take ~30 seconds. Any Node host works (Railway, Fly.io, a small VPS).

### 4. Connect Claude

In claude.ai, open the connector settings and add a custom connector with the URL:

```
https://<your-app>.onrender.com/mcp/<MCP_SECRET>
```

Then ask Claude things like *"Find everyone at Acme in the CRM"* or *"Add Jane Doe, jane@example.com, to the CRM"*.

## Local development

```bash
npm install
npm test                      # 8 tests, incl. end-to-end with the official MCP client
DEMO_MODE=true MCP_SECRET=local-dev-secret-0123456789 npm run dev
```

`DEMO_MODE=true` uses an in-memory sheet with two sample contacts, so you can try it without a Google account. Test it with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP, URL: http://localhost:3000/mcp/local-dev-secret-0123456789
```

## Project layout

```
src/index.ts        HTTP server, secret check, env config
src/server.ts       The two MCP tools
src/store.ts        Google Sheets access (get + append only) and the in-memory demo store
src/server.test.ts  End-to-end tests
```

## License

MIT
