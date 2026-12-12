import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { importPKCS8, type JWK } from "jose";

/**
 * The local signing key.
 *
 * In production the identity service holds the private key and publishes
 * the public half at its JWKS endpoint. The local development stack uses
 * this key instead, so the services can be run without an external
 * identity provider.
 *
 * The key is read from the file the installer writes, so every service in
 * the stack shares the same key.
 */
export interface LocalKeyPair {
  /** The private key, in PKCS 8 form. */
  key: CryptoKey;
  /** The key identifier, published in the JWKS. */
  keyId: string;
  /** The public key, in JWK form. */
  publicJwk: JWK;
}

/** Where the installer writes the local key. */
const KEY_PATH = process.env["AUTH_LOCAL_KEY_PATH"] ?? "/etc/craft/auth/local-key.json";

let cached: LocalKeyPair | undefined;

/**
 * The local signing key, generated once and reused.
 *
 * The key is cached, so every call in a process returns the same key and
 * the tokens it signs stay verifiable.
 *
 * @returns The key pair.
 */
export async function localKeyPair(): Promise<LocalKeyPair> {
  if (cached) return cached;

  const stored = await readStoredKey();
  cached = stored ?? (await generateKey());

  return cached;
}

/**
 * Read the stored key, if the installer wrote one.
 *
 * @returns The key pair, or undefined when there is none.
 */
async function readStoredKey(): Promise<LocalKeyPair | undefined> {
  if (!existsSync(KEY_PATH)) return undefined;

  try {
    const raw = JSON.parse(readFileSync(KEY_PATH, "utf8")) as {
      kid: string;
      privateKey: string;
      publicJwk: JWK;
    };

    return {
      key: await importPKCS8(raw.privateKey, "RS256"),
      keyId: raw.kid,
      publicJwk: publicJwkFor(raw.privateKey, raw.kid),
    };
  } catch {
    // A malformed key file falls back to a generated key, so the service
    // still starts.
    return undefined;
  }
}

/**
 * Generate a signing key.
 *
 * @returns The key pair.
 */
async function generateKey(): Promise<LocalKeyPair> {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });

  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  return {
    key: await importPKCS8(privatePem, "RS256"),
    keyId: "craft-local-key",
    publicJwk: publicJwkFor(privatePem, "craft-local-key"),
  };
}

/**
 * The public key in JWK form, derived from the private key.
 *
 * The public half is derived rather than read, so the key material is
 * always present even when the stored file predates it.
 */
function publicJwkFor(privatePem: string, keyId: string): JWK {
  const publicKey = createPublicKey(privatePem);
  const jwk = publicKey.export({ format: "jwk" });

  return { ...jwk, kid: keyId, alg: "RS256", use: "sig" } as JWK;
}

/**
 * The path the installer writes the key to.
 *
 * @returns The path.
 */
export function localKeyPath(): string {
  return KEY_PATH;
}

export { join };
