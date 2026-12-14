import { createCipheriv, createECDH, createHmac, createPrivateKey, createSign, randomBytes } from "node:crypto";

export type PushSubscriptionInput = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type PushPayload = {
  title: string;
  body: string;
  link?: string;
};

export function vapidConfig(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = (process.env.VAPID_PUBLIC_KEY ?? "").trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY ?? "").trim();
  const subject = (process.env.VAPID_SUBJECT ?? "mailto:ops@localhost").trim();
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject };
}

function b64url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString("base64url");
}

function unb64url(s: string): Buffer {
  return Buffer.from(s, "base64url");
}

function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, len: number): Buffer {
  const prk = createHmac("sha256", salt).update(ikm).digest();
  let out = Buffer.alloc(0);
  let prev = Buffer.alloc(0);
  let counter = 1;
  while (out.length < len) {
    prev = createHmac("sha256", prk).update(Buffer.concat([prev, info, Buffer.from([counter++])])).digest();
    out = Buffer.concat([out, prev]);
  }
  return out.subarray(0, len);
}

/** Sign a VAPID JWT (RFC 8292) using a raw 32-byte P-256 scalar or PKCS#8 PEM/base64url key. */
export function buildVapidHeader(endpoint: string, publicKeyB64: string, privateKeyB64: string, subject: string): string {
  const aud = new URL(endpoint).origin;
  const header = b64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(Buffer.from(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const unsigned = `${header}.${claims}`;

  const pubRaw = unb64url(publicKeyB64);
  const privRaw = unb64url(privateKeyB64);
  if (pubRaw.length !== 65 || privRaw.length !== 32) {
    throw new Error("VAPID keys must be base64url-encoded raw P-256 keys (65-byte public, 32-byte private).");
  }
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: b64url(pubRaw.subarray(1, 33)),
    y: b64url(pubRaw.subarray(33, 65)),
    d: b64url(privRaw),
  };
  const key = createPrivateKey({ key: jwk, format: "jwk" });
  const sig = createSign("SHA256").update(unsigned).sign({ key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64url(sig)}, k=${publicKeyB64}`;
}

/** Encrypt payload using RFC 8291 (aes128gcm) for Web Push. */
export function encryptPushPayload(sub: PushSubscriptionInput, payload: PushPayload): Buffer {
  const uaPub = unb64url(sub.p256dh);
  const authSecret = unb64url(sub.auth);
  if (uaPub.length !== 65 || authSecret.length !== 16) {
    throw new Error("Invalid browser push subscription keys.");
  }

  const local = createECDH("prime256v1");
  const asPub = local.generateKeys();
  const sharedSecret = local.computeSecret(uaPub);
  const salt = randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\x00"), uaPub, asPub]);
  const ikm = hkdf(authSecret, sharedSecret, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\x00"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\x00"), 12);

  const plaintext = Buffer.concat([Buffer.from(JSON.stringify(payload), "utf8"), Buffer.from([2])]);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, ciphertext]);
}

export async function sendWebPush(sub: PushSubscriptionInput, payload: PushPayload): Promise<{ ok: boolean; status: number; gone?: boolean; error?: string }> {
  const cfg = vapidConfig();
  if (!cfg) return { ok: false, status: 503, error: "VAPID keys not configured" };

  const body = encryptPushPayload(sub, payload);
  const auth = buildVapidHeader(sub.endpoint, cfg.publicKey, cfg.privateKey, cfg.subject);
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: auth,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "86400",
    },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(8000),
  });
  if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
  const gone = res.status === 404 || res.status === 410;
  const txt = await res.text().catch(() => "");
  return { ok: false, status: res.status, gone, error: txt.slice(0, 200) || `HTTP ${res.status}` };
}
