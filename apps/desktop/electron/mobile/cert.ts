import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";

/**
 * A certificate of this computer's own for the phone link. Nobody else vouches for it: the phone
 * learns its fingerprint from the QR code and accepts nothing else. Node can sign but not write
 * certificates, hence the few lines of DER.
 */
const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...len]), body]);
};
const seq = (...p: Buffer[]): Buffer => der(0x30, ...p);
const oid = (hex: string): Buffer => der(0x06, Buffer.from(hex, "hex"));
const ECDSA_SHA256 = seq(oid("2a8648ce3d040302"));
const utc = (d: Date): Buffer => der(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));

export function makeCertificate(name = "Drift", now = new Date()): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const who = seq(der(0x31, seq(oid("550403"), der(0x0c, Buffer.from(name)))));
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40; // positive, and no leading zero
  const until = new Date(now);
  until.setUTCFullYear(until.getUTCFullYear() + 20);
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ECDSA_SHA256,
    who,
    // A day back: the phone's clock may be a little behind.
    seq(utc(new Date(now.getTime() - 86_400_000)), utc(until)),
    who,
    publicKey.export({ type: "spki", format: "der" })
  );
  const cert = seq(tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), sign("sha256", tbs, privateKey)));
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString("base64").replace(/(.{64})(?=.)/g, "$1\n")}\n-----END CERTIFICATE-----\n`,
  };
}

/** What the phone compares: SHA-256 of the whole certificate. */
export const fingerprint = (cert: string): string => createHash("sha256").update(new X509Certificate(cert).raw).digest("base64url");
