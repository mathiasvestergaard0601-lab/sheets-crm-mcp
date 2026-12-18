// End-to-end test: starts the HTTP server with an in-memory sheet and talks to it with the official MCP client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "./index.js";
import { MemoryStore } from "./store.js";

const SECRET = "test-secret-0123456789abcdef";

async function setup() {
  const store = new MemoryStore(["Name", "Email", "Company"], [
    { Name: "Jane Doe", Email: "jane@example.com", Company: "Acme" },
  ]);
  const server = createApp(store, SECRET).listen(0);
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${SECRET}`)));
  return { store, server, client, base };
}

function textOf(result: any): string {
  return result.content[0].text;
}

test("lists exactly the two tools", async () => {
  const { server, client } = await setup();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["add_contact", "search_contacts"]);
  await client.close();
  server.close();
});

test("search finds contacts case-insensitively", async () => {
  const { server, client } = await setup();
  const res = await client.callTool({ name: "search_contacts", arguments: { query: "ACME" } });
  assert.match(textOf(res), /Jane Doe/);
  const none = await client.callTool({ name: "search_contacts", arguments: { query: "nobody" } });
  assert.match(textOf(none), /No contacts matched/);
  await client.close();
  server.close();
});

test("add appends a row and maps column names case-insensitively", async () => {
  const { store, server, client } = await setup();
  const res = await client.callTool({
    name: "add_contact",
    arguments: { fields: { name: "Bob", EMAIL: "bob@example.com" } },
  });
  assert.equal(res.isError, false);
  assert.equal(store.size, 2);
  const found = await client.callTool({ name: "search_contacts", arguments: { query: "bob@" } });
  assert.match(textOf(found), /Bob/);
  await client.close();
  server.close();
});

test("add rejects duplicates, unknown columns and empty input", async () => {
  const { store, server, client } = await setup();
  const dup = await client.callTool({ name: "add_contact", arguments: { fields: { Email: "JANE@example.com" } } });
  assert.equal(dup.isError, true);
  assert.match(textOf(dup), /already exists/);
  const unknown = await client.callTool({ name: "add_contact", arguments: { fields: { Salary: "1" } } });
  assert.equal(unknown.isError, true);
  assert.match(textOf(unknown), /Available columns: Name, Email, Company/);
  const empty = await client.callTool({ name: "add_contact", arguments: { fields: { Name: "   " } } });
  assert.equal(empty.isError, true);
  assert.equal(store.size, 1);
  await client.close();
  server.close();
});

test("there is no way to call a delete or update tool", async () => {
  const { server, client } = await setup();
  const res = await client
    .callTool({ name: "delete_contact", arguments: { query: "Jane" } })
    .catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }));
  assert.equal(res.isError, true);
  await client.close();
  server.close();
});

test("wrong secret returns 404, GET returns 405", async () => {
  const { server, client, base } = await setup();
  const wrong = await fetch(`${base}/mcp/wrong-secret-0123456789abcd`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(wrong.status, 404);
  const get = await fetch(`${base}/mcp/${SECRET}`);
  assert.equal(get.status, 405);
  await client.close();
  server.close();
});

test("short secrets are refused at startup", () => {
  assert.throws(() => createApp(new MemoryStore(["Name"]), "short"), /at least 24/);
});

test("SheetsStore only calls values.get/append, with RAW input", async () => {
  const { SheetsStore } = await import("./store.js");
  const fakeKey = JSON.stringify({ type: "service_account", client_email: "x@y.iam.gserviceaccount.com", private_key: "k" });
  const store = new SheetsStore(fakeKey, "sheet123", "Contacts");
  const calls: any[] = [];
  const values = {
    get: async (p: any) => {
      calls.push(["get", p.range]);
      return p.range.endsWith("1:1")
        ? { data: { values: [["Name", "Email"]] } }
        : { data: { values: [["Jane", "jane@example.com"]] } };
    },
    append: async (p: any) => {
      calls.push(["append", p.range, p.valueInputOption, p.requestBody.values]);
      return { data: {} };
    },
  };
  (store as any).sheets = { spreadsheets: { values } };
  await store.add({ Name: "=HACK()", Email: "new@example.com" });
  assert.deepEqual(calls.at(-1), ["append", "'Contacts'!A1", "RAW", [["=HACK()", "new@example.com"]]]);
  await assert.rejects(store.add({ Email: "JANE@example.com" }), /already exists/);
  assert.ok(calls.every((c) => c[0] === "get" || c[0] === "append"));
});
