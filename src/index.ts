import express, { Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from "./server.js";
import { ContactStore, MemoryStore, SheetsStore } from "./store.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing environment variable ${name}. See README.md.`);
    process.exit(1);
  }
  return value;
}

/** Accepts the service-account JSON either raw or base64-encoded (easier to paste into a host's env settings). */
function decodeCredentials(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith("{") ? trimmed : Buffer.from(trimmed, "base64").toString("utf8");
}

function buildStore(): ContactStore {
  if (process.env.DEMO_MODE === "true") {
    console.log("DEMO_MODE: using an in-memory sheet (nothing is saved).");
    return new MemoryStore(
      ["Name", "Email", "Phone", "Company", "Notes"],
      [
        { Name: "Jane Doe", Email: "jane@example.com", Phone: "+1 555 0100", Company: "Acme Inc", Notes: "Met at expo" },
        { Name: "Lars Hansen", Email: "lars@example.dk", Phone: "+45 20 00 00 00", Company: "Nordic ApS", Notes: "" },
      ],
    );
  }
  return new SheetsStore(
    decodeCredentials(required("GOOGLE_SERVICE_ACCOUNT_JSON")),
    required("SHEET_ID"),
    process.env.SHEET_NAME || "Contacts",
  );
}

/** Constant-time comparison so the secret can't be guessed via response timing. */
function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp(store: ContactStore, secret: string) {
  if (secret.length < 24) throw new Error("MCP_SECRET must be at least 24 characters.");

  const app = express();
  app.use(express.json({ limit: "100kb" }));

  app.get("/", (_req, res) => {
    res.json({ status: "ok", service: "sheets-crm-mcp" });
  });

  // The secret is part of the URL, so claude.ai can use it as a custom connector URL.
  // Stateless mode: a fresh server + transport per request.
  app.post("/mcp/:secret", async (req: Request, res: Response) => {
    if (!secretMatches(String(req.params.secret), secret)) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const server = createMcpServer(store);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("MCP request failed:", err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
      }
    }
  });

  // Stateless server: no SSE stream or session to delete.
  app.all("/mcp/:secret", (_req, res) => {
    res.status(405).set("Allow", "POST").json({ error: "Method not allowed" });
  });

  return app;
}

// Only start listening when this file is run directly (not when imported by the tests).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 3000;
  const app = createApp(buildStore(), required("MCP_SECRET"));
  app.listen(port, () => {
    console.log(`sheets-crm-mcp listening on port ${port}`);
  });
}
