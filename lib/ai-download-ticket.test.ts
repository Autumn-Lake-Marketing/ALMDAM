import assert from "node:assert/strict";
import test from "node:test";
import {
  DOWNLOAD_TICKET_TTL_S,
  PREVIEW_TICKET_TTL_S,
  downloadTicketKey,
  previewTicketExpiry,
  signDownloadTicket,
  ticketExpiry,
  verifyDownloadTicket,
  type DownloadTicket,
} from "./ai-download-ticket";

const key = downloadTicketKey("test-secret")!;
const now = Date.UTC(2026, 9, 14, 12, 0, 0);

test("no secret, no key", () => {
  assert.equal(downloadTicketKey(""), null);
  assert.equal(downloadTicketKey(undefined), null);
  assert.ok(downloadTicketKey("x"));
});

test("asset, core, and analytics tickets round-trip until they expire", () => {
  const asset: DownloadTicket = { v: 1, k: "asset", c: "conn", a: "asset-id", p: "web-large", e: ticketExpiry(now) };
  const core: DownloadTicket = { v: 1, k: "core", c: "conn", a: "kit", var: "uploaded:x", size: "medium", fmt: "png", e: ticketExpiry(now) };
  const analytics: DownloadTicket = { v: 1, k: "analytics", c: "conn", a: "top_downloads", range: "90", inactive: "60", e: ticketExpiry(now) };
  for (const payload of [asset, core, analytics]) {
    const ticket = signDownloadTicket(payload, key);
    assert.deepEqual(verifyDownloadTicket(ticket, key, now), payload);
    assert.deepEqual(verifyDownloadTicket(ticket, key, now + (DOWNLOAD_TICKET_TTL_S - 1) * 1000), payload);
    assert.equal(verifyDownloadTicket(ticket, key, now + DOWNLOAD_TICKET_TTL_S * 1000), null);
  }
});

test("preview tickets last 5 minutes and carry only the connection and the file", () => {
  assert.equal(PREVIEW_TICKET_TTL_S, 300);
  const payload: DownloadTicket = { v: 1, k: "preview", c: "conn", a: "asset-id", e: previewTicketExpiry(now) };
  const ticket = signDownloadTicket(payload, key);
  assert.deepEqual(verifyDownloadTicket(ticket, key, now), payload);
  assert.deepEqual(verifyDownloadTicket(ticket, key, now + (PREVIEW_TICKET_TTL_S - 1) * 1000), payload);
  assert.equal(verifyDownloadTicket(ticket, key, now + PREVIEW_TICKET_TTL_S * 1000), null, "dead after 5 minutes");
  // Extra fields in a preview payload are dropped, so nothing else rides along.
  const padded = signDownloadTicket({ ...payload, p: "original" } as DownloadTicket, key);
  assert.deepEqual(verifyDownloadTicket(padded, key, now), payload);
});

test("tampered, re-keyed, or malformed tickets are refused", () => {
  const ticket = signDownloadTicket({ v: 1, k: "asset", c: "conn", a: "asset-id", e: ticketExpiry(now) }, key);
  const [body, sig] = ticket.split(".");
  const forged = Buffer.from(JSON.stringify({ v: 1, k: "asset", c: "conn", a: "other", e: ticketExpiry(now) })).toString("base64url");
  const cases = [
    `${forged}.${sig}`,
    `${body}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`,
    `${body}`,
    `${body}.${sig}.x`,
    "",
    "a".repeat(3000),
  ];
  for (const value of cases) assert.equal(verifyDownloadTicket(value, key, now), null, value.slice(0, 40));
  assert.equal(verifyDownloadTicket(ticket, downloadTicketKey("other-secret")!, now), null);
  // A correctly signed payload of an unknown kind is still refused.
  const unknownKind = signDownloadTicket({ v: 1, k: "zip", c: "c", a: "a", e: ticketExpiry(now) } as unknown as DownloadTicket, key);
  assert.equal(verifyDownloadTicket(unknownKind, key, now), null);
  // An analytics ticket without a range is refused.
  const noRange = signDownloadTicket({ v: 1, k: "analytics", c: "c", a: "stale", e: ticketExpiry(now) } as unknown as DownloadTicket, key);
  assert.equal(verifyDownloadTicket(noRange, key, now), null);
});
