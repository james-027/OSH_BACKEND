import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AccountGroupsController } from "./controllers/account-groups.controller";
import { AccountGroupsService } from "./services/account-groups.service";
import { AccountGroup } from "../../entities/AccountGroup";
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
      AccountGroup,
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
  controllers: [AccountGroupsController],
  providers: [AccountGroupsService, UserAuditTrailCreateService],
  exports: [AccountGroupsService],
})
export class AccountGroupsModule {}
