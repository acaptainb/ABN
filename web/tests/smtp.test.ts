import assert from "node:assert/strict";
import test from "node:test";
import { cleanHeaderValue, deriveSmtpHost, formatRfc2822Message } from "../lib/smtp.ts";

test("deriveSmtpHost maps gmail and custom imap hosts cleanly", () => {
  assert.equal(deriveSmtpHost(null), "smtp.gmail.com");
  assert.equal(deriveSmtpHost("imap.gmail.com"), "smtp.gmail.com");
  assert.equal(deriveSmtpHost("imap.fastmail.com"), "smtp.fastmail.com");
  assert.equal(deriveSmtpHost("mail.company.com"), "mail.company.com");
});

test("cleanHeaderValue rejects CR/LF header injection", () => {
  assert.equal(cleanHeaderValue("  dispatch@abn.test ", "to"), "dispatch@abn.test");
  assert.throws(() => cleanHeaderValue("bad@abn.test\r\nBcc: evil@attacker.tld", "to"), /control character/i);
  assert.throws(() => cleanHeaderValue("Subject\nX-Injected: 1", "subject"), /control character/i);
});

test("formatRfc2822Message normalizes CRLF and dot-stuffs lines", () => {
  const msg = formatRfc2822Message({
    from: "ops@abn.test",
    to: "driver@abn.test",
    subject: "ABN Invite Link",
    text: "Hello\n.leading dot\n..\nDone",
  });
  assert.match(msg, /^From: <ops@abn\.test>\r\nTo: <driver@abn\.test>\r\nSubject: ABN Invite Link\r\n/);
  assert.match(msg, /\r\n\r\nHello\r\n\.\.leading dot\r\n\.\.\.\r\nDone\r\n\.$/);
});
