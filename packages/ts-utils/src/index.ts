import { z } from "zod";

export * from "./env.js";

/** Shared primitives mirroring packages/contracts-openapi/openapi.yaml. */
export const UserStatus = z.enum(["active", "suspended", "deleted"]);
export type UserStatus = z.infer<typeof UserStatus>;

export const MoneySchema = z.object({
  currencyCode: z.string().length(3),
  amount: z.number().int(),
});
export type Money = z.infer<typeof MoneySchema>;

export const UserSchema = z.object({
  id: z.string().min(1),
  email: z.email(),
  displayName: z.string().min(1).max(200),
  status: UserStatus,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime().optional(),
});
export type User = z.infer<typeof UserSchema>;

export const CreateUserSchema = z.object({
  email: z.email(),
  displayName: z.string().min(1).max(200),
});
export type CreateUser = z.infer<typeof CreateUserSchema>;

export const PaginationSchema = z.object({
  pageSize: z.number().int().min(1).max(200).default(50),
  pageToken: z.string().optional(),
});
export type Pagination = z.infer<typeof PaginationSchema>;

export const ListUsersResponseSchema = z.object({
  users: z.array(UserSchema),
  pagination: z.object({
    nextPageToken: z.string().optional(),
    totalSize: z.number().int().default(0),
  }),
});
export type ListUsersResponse = z.infer<typeof ListUsersResponseSchema>;

export const HealthSchema = z.object({
  status: z.enum(["SERVING", "DEGRADED", "NOT_SERVING"]),
  service: z.string(),
  version: z.string(),
  checks: z.record(z.string(), z.enum(["up", "down"])).optional(),
});
export type Health = z.infer<typeof HealthSchema>;

export const ErrorResponseSchema = z.object({
  code: z.string(),
  message: z.string(),
  requestId: z.string(),
  details: z.array(z.object({ field: z.string(), description: z.string() })).optional(),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
