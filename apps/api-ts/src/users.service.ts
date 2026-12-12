import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  CreateUserSchema,
  type CreateUser,
  type User,
} from "@craft/ts-utils";

import { hashPassword } from "./auth/password.service.js";
import type { Database } from "./db/client.js";
import { users } from "./db/schema.generated.js";

/**
 * The user service.
 *
 * The queries go through the ORM, so the values are always parameterised.
 */
@Injectable()
export class UsersService {
  constructor(private readonly db: Database) {}

  /**
   * Create a user.
   *
   * @param input - The user to create.
   * @returns The created user.
   */
  async create(input: CreateUser): Promise<User> {
    const parsed = CreateUserSchema.safeParse(input);
    if (!parsed.success) {
      throw new ConflictException({
        code: "VALIDATION_FAILED",
        message: "Request payload failed validation.",
      });
    }

    const existing = await this.findByEmail(parsed.data.email);
    if (existing) {
      throw new ConflictException({
        code: "USER_EMAIL_TAKEN",
        message: "A user with this email already exists.",
      });
    }

    const now = new Date();

    const [row] = await this.db
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        email: parsed.data.email,
        display_name: parsed.data.displayName,
        // The password hash is generated here, so the plain password never
        // reaches the database.
        password_hash: await hashPassword(randomUUID()),
        status: "active",
        roles: {},
        metadata: null,
        created_at: now,
        updated_at: now,
      })
      .returning();

    if (!row) {
      throw new ConflictException({
        code: "USER_CREATE_FAILED",
        message: "The user could not be created.",
      });
    }

    return toUser(row);
  }

  /**
   * Find a user by id.
   *
   * @param id - The user's identifier.
   * @returns The user.
   */
  async findOne(id: string): Promise<User> {
    const [row] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);

    if (!row) {
      throw new NotFoundException({
        code: "USER_NOT_FOUND",
        message: `No user with id ${id}.`,
      });
    }

    return toUser(row);
  }

  /**
   * Find a user by email.
   *
   * @param email - The user's email address.
   * @returns The user, if there is one.
   */
  async findByEmail(email: string): Promise<User | undefined> {
    const [row] = await this.db
      .select()
      .from(users)
      .where(eq(users.email, email.trim().toLowerCase()))
      .limit(1);

    return row ? toUser(row) : undefined;
  }

  /**
   * List users, optionally filtered by status.
   *
   * @param limit - How many users to return.
   * @param status - The status to filter by.
   * @returns The users and the total.
   */
  async findAll(
    limit = 50,
    status?: string,
  ): Promise<{ users: User[]; totalSize: number }> {
    try {
      const query = this.db.select().from(users);

      const rows = status
        ? await query.where(eq(users.status, status)).limit(limit)
        : await query.limit(limit);

      return { users: rows.map(toUser), totalSize: rows.length };
    } catch (error) {
      throw new Error(
        `listing the users failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  /**
   * Remove a user.
   *
   * @param id - The user's identifier.
   */
  async remove(id: string): Promise<void> {
    const rows = await this.db.delete(users).where(eq(users.id, id)).returning();

    if (rows.length === 0) {
      throw new NotFoundException({
        code: "USER_NOT_FOUND",
        message: `No user with id ${id}.`,
      });
    }
  }
}

/**
 * Map a database row to the public shape.
 *
 * @param row - The row returned by the query builder.
 * @returns The mapped user.
 */
function toUser(row: typeof users.$inferSelect): User {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    status: row.status,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  } as User;
}

/**
 * Render a timestamp as an ISO 8601 string.
 *
 * The driver may hand back a Date or a string, depending on how the value
 * was decoded, so both are accepted.
 *
 * @param value - The timestamp.
 * @returns The ISO 8601 form.
 */
function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
