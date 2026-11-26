import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { MainAccountGroupsController } from "./controllers/main-account-groups.controller";
import { MainAccountGroupsService } from "./services/main-account-groups.service";
import { MainAccountGroup } from "../../entities/MainAccountGroup";
import { UsersModule } from "../users/users.module";
import { UserAuditTrailCreateService } from "src/modules/users/services/user-audit-trail-create.service";
import { UserAuditTrail } from "src/entities/UserAuditTrail";
import { UserPermissions } from "src/entities/UserPermissions";
import { Module as AppModule } from "../../entities/Module";
import { Action } from "src/entities/Action";
import { Location } from "src/entities/Location";
import { SSEModule } from "../sse/sse.module";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      MainAccountGroup,
      UserAuditTrail,
      UserPermissions,
      AppModule,
      Action,
      Location,
    ]),
    UsersModule,
    SSEModule,
  ],
  controllers: [MainAccountGroupsController],
  providers: [MainAccountGroupsService, UserAuditTrailCreateService],
  exports: [MainAccountGroupsService],
})
export class MainAccountGroupsModule {}
