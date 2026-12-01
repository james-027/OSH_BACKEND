import {
  IsNotEmpty,
  IsString,
  MaxLength,
  IsOptional,
  IsInt,
  Min,
} from "class-validator";

export class CreateMainAccountGroupDto {
  @IsNotEmpty({ message: "Main account group name is required" })
  @IsString({ message: "Main account group name must be a string" })
  @MaxLength(255, {
    message: "Main account group name cannot be longer than 255 characters",
  })
  main_account_group_name!: string;

  @IsOptional()
  @IsString({ message: "Main account group abbreviation must be a string" })
  @MaxLength(50, {
    message:
      "Main account group abbreviation cannot be longer than 50 characters",
  })
  main_account_group_abbr?: string;

  @IsOptional()
  @IsInt({ message: "Status ID must be an integer" })
  status_id?: number;

  @IsOptional()
  @IsInt({ message: "Access key ID must be an integer" })
  @Min(1, { message: "Access key ID must be a positive integer" })
  access_key_id?: number;
}
