import { google, sheets_v4 } from "googleapis";

/** One contact = one row. Keys are the sheet's header names. */
export type Contact = Record<string, string>;

/**
 * The only operations the server can perform on the CRM.
 * There is deliberately no update or delete here: the MCP tools
 * cannot change or remove existing rows because no code path exists for it.
 */
export interface ContactStore {
  headers(): Promise<string[]>;
  search(query: string, limit: number): Promise<Contact[]>;
  add(contact: Contact): Promise<Contact>;
}

const MAX_FIELD_LENGTH = 500;

/** Cleans input before it is written: trims, caps length, strips control characters. */
export function sanitize(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, MAX_FIELD_LENGTH);
}

function matches(contact: Contact, query: string): boolean {
  const q = query.toLowerCase();
  return Object.values(contact).some((v) => v.toLowerCase().includes(q));
}

/** Finds the header that holds email addresses, if any (used for duplicate checks). */
function emailHeader(headers: string[]): string | undefined {
  return headers.find((h) => /e-?mail/i.test(h));
}

export class DuplicateContactError extends Error {}

/** Shared logic for both stores: duplicate check on email before appending. */
async function checkDuplicate(store: ContactStore, contact: Contact) {
  const key = emailHeader(await store.headers());
  const email = key ? contact[key] : undefined;
  if (!key || !email) return;
  const existing = await store.search(email, 50);
  if (existing.some((c) => (c[key] ?? "").toLowerCase() === email.toLowerCase())) {
    throw new DuplicateContactError(`A contact with ${key} "${email}" already exists.`);
  }
}

/** Google Sheets store. Uses only values.get and values.append. */
export class SheetsStore implements ContactStore {
  private sheets: sheets_v4.Sheets;
  private cachedHeaders?: string[];

  constructor(
    credentialsJson: string,
    private spreadsheetId: string,
    private sheetName: string,
  ) {
    const credentials = JSON.parse(credentialsJson);
    const auth = new google.auth.JWT({
      email: credentials.client_email,
      key: credentials.private_key,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    this.sheets = google.sheets({ version: "v4", auth });
  }

  private range(a1: string) {
    return `'${this.sheetName.replace(/'/g, "''")}'!${a1}`;
  }

  async headers(): Promise<string[]> {
    if (this.cachedHeaders) return this.cachedHeaders;
    const res = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: this.range("1:1"),
    });
    const row = (res.data.values?.[0] ?? []).map((h) => String(h).trim()).filter(Boolean);
    if (row.length === 0) throw new Error("The sheet has no header row (row 1 must contain column names).");
    this.cachedHeaders = row;
    return row;
  }

  private async allRows(): Promise<Contact[]> {
    const headers = await this.headers();
    const res = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: this.range("A2:ZZ"),
    });
    return (res.data.values ?? []).map((row) =>
      Object.fromEntries(headers.map((h, i) => [h, String(row[i] ?? "")])),
    );
  }

  async search(query: string, limit: number): Promise<Contact[]> {
    const rows = await this.allRows();
    return rows.filter((c) => matches(c, query)).slice(0, limit);
  }

  async add(contact: Contact): Promise<Contact> {
    await checkDuplicate(this, contact);
    const headers = await this.headers();
    // "RAW" stores text exactly as given, so input like "=IMPORTXML(...)" is never run as a formula.
    await this.sheets.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: this.range("A1"),
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: [headers.map((h) => contact[h] ?? "")] },
    });
    return contact;
  }
}

/** In-memory store for local testing and demo mode (no Google account needed). */
export class MemoryStore implements ContactStore {
  constructor(
    private cols: string[],
    private rows: Contact[] = [],
  ) {}

  async headers() {
    return this.cols;
  }

  async search(query: string, limit: number) {
    return this.rows.filter((c) => matches(c, query)).slice(0, limit);
  }

  async add(contact: Contact) {
    await checkDuplicate(this, contact);
    const row = Object.fromEntries(this.cols.map((h) => [h, contact[h] ?? ""]));
    this.rows.push(row);
    return row;
  }

  get size() {
    return this.rows.length;
  }
}
