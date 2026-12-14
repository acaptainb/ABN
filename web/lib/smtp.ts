import * as tls from "node:tls";

export type SmtpMailInput = {
  from: string;
  to: string;
  subject: string;
  text: string;
  appPassword: string;
  imapHost?: string | null;
};

export function deriveSmtpHost(imapHost?: string | null): string {
  const host = (imapHost ?? "").trim().toLowerCase();
  if (!host || host === "imap.gmail.com") return "smtp.gmail.com";
  if (host.startsWith("imap.")) return `smtp.${host.slice(5)}`;
  return host;
}

export function cleanHeaderValue(value: string, field: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Invalid control character in ${field}`);
  }
  return value.trim();
}

export function formatRfc2822Message(opts: { from: string; to: string; subject: string; text: string }): string {
  const from = cleanHeaderValue(opts.from, "from");
  const to = cleanHeaderValue(opts.to, "to");
  const subject = cleanHeaderValue(opts.subject, "subject");
  const date = new Date().toUTCString();
  const normalizedBody = opts.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n");
  // Dot-stuff lines beginning with '.' per RFC 5321 §4.5.2
  const stuffedBody = normalizedBody.replace(/(^|\r\n)\./g, "$1..");
  return [
    `From: <${from}>`,
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Date: ${date}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: 8bit`,
    "",
    stuffedBody,
    ".",
  ].join("\r\n");
}

function createLineReader(socket: tls.TLSSocket) {
  let buf = "";
  let settled = false;
  const queue: string[] = [];
  let waiter: { resolve: (line: string) => void; reject: (err: Error) => void } | null = null;

  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buf += chunk;
    while (true) {
      const idx = buf.indexOf("\r\n");
      if (idx === -1) break;
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      if (waiter) {
        const w = waiter;
        waiter = null;
        w.resolve(line);
      } else {
        queue.push(line);
      }
    }
  });

  const fail = (err: Error) => {
    if (settled) return;
    settled = true;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w.reject(err);
    }
  };
  socket.on("error", fail);
  socket.on("timeout", () => fail(new Error("SMTP connection timed out")));
  socket.on("close", () => fail(new Error("SMTP connection closed unexpectedly")));

  async function nextLine(): Promise<string> {
    if (queue.length > 0) return queue.shift()!;
    return new Promise((resolve, reject) => {
      waiter = { resolve, reject };
    });
  }

  async function readResponse(expectedPrefixes: string[]): Promise<string> {
    const lines: string[] = [];
    while (true) {
      const line = await nextLine();
      lines.push(line);
      if (line.length >= 4 && line[3] === "-") continue;
      const code = line.slice(0, 3);
      if (!expectedPrefixes.some((p) => code.startsWith(p))) {
        throw new Error(`SMTP error (${lines.join(" | ")})`);
      }
      return lines.join("\n");
    }
  }

  return { readResponse };
}

export async function sendSmtpMail(input: SmtpMailInput): Promise<void> {
  const from = cleanHeaderValue(input.from, "from");
  const to = cleanHeaderValue(input.to, "to");
  if (!/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(from)) throw new Error("Invalid sender email");
  if (!/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(to)) throw new Error("Invalid recipient email");

  const host = deriveSmtpHost(input.imapHost);
  const rawMessage = formatRfc2822Message({ from, to, subject: input.subject, text: input.text });

  const socket = tls.connect({ host, port: 465, servername: host, timeout: 12000 });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("secureConnect", resolve);
      socket.once("error", reject);
    });

    const { readResponse } = createLineReader(socket);
    const send = (cmd: string) => {
      socket.write(`${cmd}\r\n`);
    };

    await readResponse(["220"]);
    send("EHLO abn-server.local");
    await readResponse(["250"]);

    const authToken = Buffer.from(`\u0000${from}\u0000${input.appPassword}`, "utf8").toString("base64");
    send(`AUTH PLAIN ${authToken}`);
    await readResponse(["235"]);

    send(`MAIL FROM:<${from}>`);
    await readResponse(["250"]);

    send(`RCPT TO:<${to}>`);
    await readResponse(["250", "251"]);

    send("DATA");
    await readResponse(["354"]);

    socket.write(`${rawMessage}\r\n`);
    await readResponse(["250"]);

    send("QUIT");
    await readResponse(["221"]).catch(() => {});
  } finally {
    socket.destroy();
  }
}
