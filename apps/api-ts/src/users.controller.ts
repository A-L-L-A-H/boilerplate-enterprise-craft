import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { AuthGuard } from "./auth/auth.guard.js";
import {
  CreateUserSchema,
  UserStatus,
  type CreateUser,
  type ListUsersResponse,
  type User,
} from "@craft/ts-utils";

import { UsersService } from "./users.service.js";

@Controller("v1/users")
@UseGuards(AuthGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(@Body() body: unknown): Promise<User> {
    const parsed = CreateUserSchema.safeParse(body);
    if (!parsed.success) {
      return this.users.create(body as CreateUser);
    }
    return this.users.create(parsed.data);
  }

  @Get()
  async list(
    @Query("page_size") pageSize?: string,
    @Query("page_token") _pageToken?: string,
    @Query("status") status?: string,
  ): Promise<ListUsersResponse> {
    const size = Number.parseInt(pageSize ?? "50", 10);
    const limit = Number.isFinite(size) ? Math.min(Math.max(size, 1), 200) : 50;
    const statusFilter = UserStatus.safeParse(status);
    const { users, totalSize } = await this.users.findAll(
      limit,
      statusFilter.success ? statusFilter.data : undefined,
    );
    return { users, pagination: { totalSize } };
  }

  @Get(":id")
  findOne(@Param("id") id: string): Promise<User> {
    return this.users.findOne(id);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param("id") id: string): Promise<void> {
    return this.users.remove(id);
  }
}
