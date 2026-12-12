import { eq, sql } from "drizzle-orm";

import type { Database } from "./client.js";
import { users } from "./schema.generated.js";

/** A user row. */
export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  status: string;
  roles: Record<string, unknown>;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The input for creating a user. */
export interface CreateUserInput {
  email: string;
  displayName: string;
  /** The Argon2 hash of the user's password. */
  passwordHash: string;
  status?: string;
  roles?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

/**
 * The user repository.
 *
 * Every query is built by the query builder, so values are parameterised
 * and SQL injection is structurally impossible.
 */
export class UsersRepository {
  constructor(private readonly db: Database) {}

  /** Create a user. */
  async create(input: CreateUserInput): Promise<UserRecord> {
    const [row] = await this.db
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        email: input.email,
        display_name: input.displayName,
        password_hash: input.passwordHash,
        status: input.status ?? "active",
        roles: input.roles ?? {},
        metadata: input.metadata ?? null,
        created_at: new Date(),
        updated_at: new Date(),
      })
      .returning();

    if (!row) {
      throw new Error("insert returned no row");
    }

    return toUserRecord(row);
  }

  /** Fetch a user by id. */
  async findById(id: string): Promise<UserRecord | undefined> {
    const [row] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    return row ? toUserRecord(row) : undefined;
  }

  /** Fetch a user by email. */
  async findByEmail(email: string): Promise<UserRecord | undefined> {
    const [row] = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    return row ? toUserRecord(row) : undefined;
  }

  /** List users, optionally filtered by status. */
  async list(limit = 50, status?: string): Promise<UserRecord[]> {
    const query = this.db.select().from(users);

    const rows = status
      ? await query.where(eq(users.status, status)).limit(limit)
      : await query.limit(limit);

    return rows.map(toUserRecord);
  }

  /** Update a user's display name. */
  async updateDisplayName(id: string, displayName: string): Promise<UserRecord | undefined> {
    const [row] = await this.db
      .update(users)
      .set({ display_name: displayName, updated_at: new Date() })
      .where(eq(users.id, id))
      .returning();

    return row ? toUserRecord(row) : undefined;
  }

  /** Delete a user. */
  async delete(id: string): Promise<boolean> {
    const rows = await this.db.delete(users).where(eq(users.id, id)).returning();
    return rows.length > 0;
  }

  /** Count the users, optionally filtered by status. */
  async count(status?: string): Promise<number> {
    const condition = status ? eq(users.status, status) : undefined;

    const [row] = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(users)
      .where(condition);

    return row?.value ?? 0;
  }
}

/**
 * Map a database row to the public shape.
 *
 * @param row - The row returned by the query builder.
 * @returns The mapped record.
 */
function toUserRecord(row: typeof users.$inferSelect): UserRecord {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    status: row.status,
    roles: (row.roles as Record<string, unknown> | null) ?? {},
    metadata: (row.metadata as Record<string, unknown> | null) ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
