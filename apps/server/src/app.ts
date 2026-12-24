import "reflect-metadata";
import { Module, type DynamicModule, type LogLevel } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { IoAdapter } from "@nestjs/platform-socket.io";
import { Auth, SessionGuard } from "./auth.js";
import { CONFIG, type Config } from "./config.js";
import { AccountController, HealthController, WorkspaceController } from "./controllers.js";
import { Db } from "./db.js";
import { ErrorFilter } from "./errors.js";
import { Files } from "./files.js";
import { Live } from "./live.js";
import { Oidc } from "./oidc.js";
import { Team } from "./team.js";

@Module({})
export class AppModule {
  static with(config: Config): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, AccountController, WorkspaceController],
      providers: [
        { provide: CONFIG, useValue: config },
        Db, Auth, Oidc, Team, Files, Live,
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_FILTER, useClass: ErrorFilter },
      ],
    };
  }
}

export async function createApp(config: Config, logger: LogLevel[] = ["warn", "error"]): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.with(config), { logger, bodyParser: false });
  app.disable("x-powered-by");
  if (config.trustProxy) app.set("trust proxy", 1);
  app.useBodyParser("json", { limit: "2mb" });
  app.useWebSocketAdapter(new IoAdapter(app));
  app.enableShutdownHooks();
  return app;
}
