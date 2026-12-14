import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHmac, createPublicKey, createVerify } from "node:crypto";
import test from "node:test";
import { buildVapidHeader, encryptPushPayload } from "../lib/webpush.ts";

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

test("buildVapidHeader signs a valid ES256 VAPID JWT", () => {
  const ecdh = createECDH("prime256v1");
  const pubRaw = ecdh.generateKeys();
  const privRaw = ecdh.getPrivateKey();
  const pubB64 = pubRaw.toString("base64url");
  const privB64 = privRaw.toString("base64url");

  const header = buildVapidHeader("https://fcm.googleapis.com/fcm/send/abc", pubB64, privB64, "mailto:ops@abn.test");
  assert.ok(header.startsWith("vapid t="));
  const [jwtPart, keyPart] = header.replace("vapid t=", "").split(", k=");
  assert.equal(keyPart, pubB64);

  const [h, p, s] = jwtPart.split(".");
  const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, "mailto:ops@abn.test");

  const pubKey = createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: pubRaw.subarray(1, 33).toString("base64url"),
      y: pubRaw.subarray(33, 65).toString("base64url"),
    },
    format: "jwk",
  });
  const ok = createVerify("SHA256")
    .update(`${h}.${p}`)
    .verify({ key: pubKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
  assert.equal(ok, true);
});

test("encryptPushPayload round-trips RFC 8291 aes128gcm payload", () => {
  const ua = createECDH("prime256v1");
  const uaPub = ua.generateKeys();
  const authSecret = Buffer.from("0123456789abcdef");

  const payload = { title: "Late Risk", body: "Truck 104 running 20 min late", link: "/dispatch" };
  const packet = encryptPushPayload(
    { endpoint: "https://push.example/sub/1", p256dh: uaPub.toString("base64url"), auth: authSecret.toString("base64url") },
    payload,
  );

  const salt = packet.subarray(0, 16);
  const idlen = packet[20];
  const asPub = packet.subarray(21, 21 + idlen);
  const cipherAndTag = packet.subarray(21 + idlen);
  const ciphertext = cipherAndTag.subarray(0, cipherAndTag.length - 16);
  const tag = cipherAndTag.subarray(cipherAndTag.length - 16);

  const shared = ua.computeSecret(asPub);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\x00"), uaPub, asPub]);
  const ikm = hkdf(authSecret, shared, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\x00"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\x00"), 12);

  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(plain[plain.length - 1], 2);
  assert.deepEqual(JSON.parse(plain.subarray(0, plain.length - 1).toString("utf8")), payload);
});
