import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ContactStore, DuplicateContactError, sanitize } from "./store.js";

function text(value: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
    isError,
  };
}

/** Builds the MCP server. Exactly two tools: search_contacts and add_contact. */
export function createMcpServer(store: ContactStore): McpServer {
  const server = new McpServer({ name: "sheets-crm", version: "1.0.0" });

  server.registerTool(
    "search_contacts",
    {
      title: "Search contacts",
      description:
        "Search the CRM (a Google Sheet) for contacts. Matches the query against every column " +
        "(name, email, company, etc.), case-insensitive. Read-only.",
      inputSchema: {
        query: z.string().min(1).max(200).describe("Text to look for, e.g. a name, email or company"),
        limit: z.number().int().min(1).max(50).default(10).describe("Max results (1-50)"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ query, limit }) => {
      try {
        const results = await store.search(sanitize(query), limit);
        if (results.length === 0) return text(`No contacts matched "${query}".`);
        return text({ count: results.length, contacts: results });
      } catch (err) {
        return text(`Search failed: ${(err as Error).message}`, true);
      }
    },
  );

  server.registerTool(
    "add_contact",
    {
      title: "Add contact",
      description:
        "Add ONE new contact as a new row at the bottom of the CRM sheet. " +
        "Fields are matched to the sheet's column headers (call search_contacts or check the " +
        "error message to see the available columns). Cannot edit or delete existing rows. " +
        "Rejects duplicates with the same email.",
      inputSchema: {
        fields: z
          .record(z.string(), z.string().max(500))
          .describe('Column name -> value, e.g. {"Name": "Jane Doe", "Email": "jane@example.com"}'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ fields }) => {
      try {
        const headers = await store.headers();
        const lower = new Map(headers.map((h) => [h.toLowerCase(), h]));
        const contact: Record<string, string> = {};
        const unknown: string[] = [];
        for (const [key, value] of Object.entries(fields)) {
          const header = lower.get(key.trim().toLowerCase());
          if (header) contact[header] = sanitize(value);
          else unknown.push(key);
        }
        if (unknown.length > 0) {
          return text(`Unknown column(s): ${unknown.join(", ")}. Available columns: ${headers.join(", ")}.`, true);
        }
        if (Object.values(contact).every((v) => v === "")) {
          return text(`No values given. Available columns: ${headers.join(", ")}.`, true);
        }
        const added = await store.add(contact);
        return text({ added });
      } catch (err) {
        if (err instanceof DuplicateContactError) return text(err.message, true);
        return text(`Could not add contact: ${(err as Error).message}`, true);
      }
    },
  );

  return server;
}
