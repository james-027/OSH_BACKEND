import { PartialType } from "@nestjs/mapped-types";
import { CreateMainAccountGroupDto } from "./CreateMainAccountGroupDto";

export class UpdateMainAccountGroupDto extends PartialType(
  CreateMainAccountGroupDto,
) {}
