import { hash, verify } from "@node-rs/argon2";

/**
 * The parameters the password hash uses.
 *
 * Argon2id is the default: it resists both side-channel and time-based
 * attacks. The parameters are the ones the OWASP password storage cheat
 * sheet recommends for a 64 MiB memory budget.
 */
const ARGON2_OPTIONS = {
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
  outputLen: 32,
} as const;

/**
 * Hash a password.
 *
 * @param password - The plain password.
 * @returns The encoded hash.
 */
export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

/**
 * Check a password against a stored hash.
 *
 * The comparison is constant-time, so a wrong password cannot be
 * distinguished from a wrong hash by timing.
 *
 * @param password - The plain password.
 * @param encoded - The stored hash.
 * @returns Whether the password matches.
 */
export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  try {
    return await verify(encoded, password, ARGON2_OPTIONS);
  } catch {
    // A malformed hash is a failed verification, not an error.
    return false;
  }
}

/**
 * Check a password against the platform's minimum requirements.
 *
 * @param password - The plain password.
 * @returns The problems found. Empty when the password is acceptable.
 */
export function checkPasswordStrength(password: string): string[] {
  const problems: string[] = [];

  if (password.length < 12) {
    problems.push("the password must be at least 12 characters long");
  }
  if (!/[a-z]/.test(password)) {
    problems.push("the password must contain a lower case letter");
  }
  if (!/[A-Z]/.test(password)) {
    problems.push("the password must contain an upper case letter");
  }
  if (!/[0-9]/.test(password)) {
    problems.push("the password must contain a digit");
  }

  return problems;
}
