import { Global, Module } from "@nestjs/common";
import { PessimisticLockService } from "./pessimistic-lock.service";

@Global()
@Module({
  providers: [PessimisticLockService],
  exports: [PessimisticLockService],
})
export class PessimisticLockModule {}
