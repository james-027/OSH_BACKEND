import { Transform } from "class-transformer";
import {
  IsNumber,
  IsOptional,
  IsString,
} from "class-validator";

export class UpdateStaffTransferDto {
  @IsNumber()
  vendor_id: number;

  @IsNumber()
  location_id: number;

  @IsOptional()
  @Transform(({ value }) =>
    value === "" || value === null ? undefined : Number(value),
  )
  @IsNumber()
  allowance?: number;

  @IsOptional()
  @Transform(({ value }) =>
    value === "" || value === null ? undefined : Number(value),
  )
  @IsNumber()
  salary_rate?: number;

  @IsString()
  effectivity_date: string;

  @IsOptional()
  @IsString()
  remarks?: string;
}