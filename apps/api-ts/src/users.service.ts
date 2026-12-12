import { Injectable, NotFoundException, ConflictException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { CreateUserSchema, type CreateUser, type User, type UserStatus } from "@craft/ts-utils";

/**
 * In-memory user store.
 *
 * Intentionally a stub: the monorepo foundation demonstrates the layering
 * (controller -> service -> repository) without forcing a database choice
 * on downstream teams. Swap the Map for a real repository implementation
 * without touching the controller.
 */
@Injectable()
export class UsersService {
  private readonly users = new Map<string, User>();

  create(input: CreateUser): User {
    const parsed = CreateUserSchema.safeParse(input);
    if (!parsed.success) {
      throw new ConflictException({
        code: "VALIDATION_FAILED",
        message: "Request payload failed validation.",
      });
    }

    const duplicate = [...this.users.values()].some((user) => user.email === parsed.data.email);
    if (duplicate) {
      throw new ConflictException({
        code: "USER_EMAIL_TAKEN",
        message: "A user with this email already exists.",
      });
    }

    const now = new Date().toISOString();
    const user: User = {
      id: randomUUID(),
      email: parsed.data.email,
      displayName: parsed.data.displayName,
      status: "active",
      createdAt: now,
      updatedAt: now,
    };

    this.users.set(user.id, user);
    return user;
  }

  findAll(pageSize = 50, status?: UserStatus): { users: User[]; totalSize: number } {
    const filtered = status
      ? [...this.users.values()].filter((u) => u.status === status)
      : [...this.users.values()];
    return { users: filtered.slice(0, pageSize), totalSize: filtered.length };
  }

  findOne(id: string): User {
    const user = this.users.get(id);
    if (!user) {
      throw new NotFoundException({
        code: "USER_NOT_FOUND",
        message: `No user with id ${id}.`,
      });
    }
    return user;
  }

  remove(id: string): void {
    this.findOne(id);
    this.users.delete(id);
  }
}
