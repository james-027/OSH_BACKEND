import { PartialType } from "@nestjs/mapped-types";
import { CreateAccountGroupDto } from "./CreateAccountGroupDto";

export class UpdateAccountGroupDto extends PartialType(CreateAccountGroupDto) {}
