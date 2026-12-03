import {
  IsArray,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
} from "class-validator";
import { Type } from "class-transformer";

export class StaffReportFilter{

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  @Type(() => Number)
  staff_ids?: number[];
  
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  access_key_id?: number;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  @Type(() => Number)
  vendor_ids?: number[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  @Type(() => Number)
  location_ids?: number[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  movement_type_ids?: number;


  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  @Type(() => Number)
  status_ids?: number[];
}

