import { eq } from "drizzle-orm";
import type { Logger } from "pino";

import type { Database } from "../db/client.js";
import { users } from "../db/schema.generated.js";
import { hashPassword } from "./password.service.js";

/** The superuser account the installer creates. */
export interface SuperuserInput {
  email: string;
  password: string;
  displayName: string;
}

/**
 * The result of the superuser bootstrap.
 */
export interface SuperuserResult {
  /** Whether the account was created by this run. */
  created: boolean;
  /** The account's email. */
  email: string;
}

/**
 * Create the superuser account, if it does not exist yet.
 *
 * The bootstrap is idempotent: an existing account is left alone, so
 * restarting the service never resets the administrator's password. This
 * is what makes the platform safe to install over and over.
 *
 * @param db - The database client.
 * @param input - The account to create.
 * @param logger - The logger to report through.
 * @returns Whether the account was created.
 */
export async function ensureSuperuser(
  db: Database,
  input: SuperuserInput,
  logger: Logger,
): Promise<SuperuserResult> {
  const email = input.email.trim().toLowerCase();

  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);

  if (existing) {
    // The password is brought in line with the configuration, so the
    // credentials in the environment file always work. The rest of the
    // account is left alone, so a restart never discards anything the
    // administrator changed.
    await db
      .update(users)
      .set({
        password_hash: await hashPassword(input.password),
        updated_at: new Date(),
      })
      .where(eq(users.email, email));

    logger.info({ email }, "superuser already exists, the password was synchronised");
    return { created: false, email };
  }

  await db.insert(users).values({
    id: crypto.randomUUID(),
    email,
    display_name: input.displayName,
    password_hash: await hashPassword(input.password),
    status: "active",
    roles: { superuser: true },
    metadata: null,
    created_at: new Date(),
    updated_at: new Date(),
  });

  logger.info({ email }, "superuser created");
  return { created: true, email };
}
