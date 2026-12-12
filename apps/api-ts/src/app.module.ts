import { Module } from "@nestjs/common";
import { loadServiceEnv } from "@craft/ts-utils";

import { HealthController } from "./health.controller.js";
import { UsersController } from "./users.controller.js";
import { UsersService } from "./users.service.js";

@Module({
  controllers: [HealthController, UsersController],
  providers: [
    UsersService,
    {
      provide: "SERVICE_NAME",
      useValue: loadServiceEnv().SERVICE_NAME,
    },
    {
      provide: "SERVICE_VERSION",
      useValue: loadServiceEnv().SERVICE_VERSION,
    },
  ],
})
export class AppModule {}
