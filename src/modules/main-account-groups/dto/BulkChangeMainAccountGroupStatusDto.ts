import {
  IsArray,
  ArrayNotEmpty,
  IsInt,
  Min,
  IsIn,
  IsOptional,
  IsString,
} from "class-validator";
import { STATUS_IDS } from "src/constants/customConstants";

export class BulkChangeMainAccountGroupStatusDto {
  @IsArray({ message: "IDs must be an array" })
  @ArrayNotEmpty({ message: "IDs array must not be empty" })
  @IsInt({ each: true, message: "Each ID must be an integer" })
  @Min(1, { each: true, message: "Each ID must be a positive integer" })
  ids!: number[];

  @IsInt({ message: "Status ID must be an integer" })
  @IsIn([STATUS_IDS.ACTIVE, STATUS_IDS.INACTIVE], {
    message: "Status ID must be 1 (Active) or 2 (Inactive)",
  })
  status_id!: number;

  @IsOptional()
  @IsString({ message: "Undo/status reason must be a string" })
  undo_reason?: string;
}
