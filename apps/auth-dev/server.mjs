#!/usr/bin/env node
/**
 * The development identity provider.
 *
 * In production the platform verifies its tokens against the JWKS endpoint
 * of a real identity provider. The local stack has no such provider, so
 * this small service publishes the development key at the well-known JWKS
 * path and signs the tokens the platform issues.
 *
 * The key is written to disk by the installer, so every service in the
 * stack signs and verifies with the same key.
 */
import { createServer } from "node:http";
import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { importPKCS8 } from "jose";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const KEY_PATH = process.env["AUTH_LOCAL_KEY_PATH"] ?? "/etc/craft/auth/local-key.json";
const PORT = Number.parseInt(process.env["AUTH_PORT"] ?? "8085", 10);
const HOST = process.env["AUTH_HOST"] ?? "0.0.0.0";

/**
 * Load the development key, generating one when there is none.
 */
async function loadKey() {
  try {
    const raw = await readFile(KEY_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    // A missing key file means the installer has not run, so one is
    // generated here and written for the other services to use.
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    const key = {
      kid: "craft-local-key",
      privateKey: privatePem,
      publicJwk: publicJwkFor(privatePem),
    };

    await mkdir(dirname(KEY_PATH), { recursive: true });
    await writeFile(KEY_PATH, JSON.stringify(key, null, 2), "utf8");

    console.log(`[auth] generated a development key at ${KEY_PATH}`);
    return key;
  }
}

/**
 * The public key in JWK form, derived from the private key.
 */
function publicJwkFor(privatePem) {
  const publicKey = createPublicKey(privatePem);
  const jwk = publicKey.export({ format: "jwk" });

  return { ...jwk, kid: "craft-local-key", alg: "RS256", use: "sig" };
}

async function main() {
  const key = await loadKey();

  // A key file written by an older build has no key material, so the
  // public key is derived again.
  key.publicJwk = publicJwkFor(key.privateKey);

  // The key is verified once, so a malformed key fails at start-up rather
  // than at the first request.
  await importPKCS8(key.privateKey, "RS256");

  const server = createServer((request, response) => {
    if (request.url === "/.well-known/jwks.json" || request.url === "/jwks.json") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ keys: [key.publicJwk] }));
      return;
    }

    if (request.url === "/healthz") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          status: "SERVING",
          service: "auth",
          keyId: createHash("sha256").update(key.kid).digest("hex").slice(0, 12),
        }),
      );
      return;
    }

    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: "NOT_FOUND", message: "No such endpoint." }));
  });

  server.listen(PORT, HOST, () => {
    console.log(`[auth] development identity provider listening on http://${HOST}:${PORT}`);
    console.log(`[auth] JWKS at http://${HOST}:${PORT}/.well-known/jwks.json`);
  });
}

void main().catch((error) => {
  console.error("[auth] failed to start", error);
  process.exit(1);
});
