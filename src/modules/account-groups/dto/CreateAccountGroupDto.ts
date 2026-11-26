import {
  IsNotEmpty,
  IsString,
  MaxLength,
  IsOptional,
  IsInt,
  Min,
} from "class-validator";

export class CreateAccountGroupDto {
  @IsNotEmpty({ message: "Account group name is required" })
  @IsString({ message: "Account group name must be a string" })
  @MaxLength(255, {
    message: "Account group name cannot be longer than 255 characters",
  })
  account_group_name!: string;

  @IsOptional()
  @IsString({ message: "Account group abbreviation must be a string" })
  @MaxLength(50, {
    message: "Account group abbreviation cannot be longer than 50 characters",
  })
  account_group_abbr?: string;

  @IsOptional()
  @IsInt({ message: "Status ID must be an integer" })
  status_id?: number;

  @IsOptional()
  @IsInt({ message: "Access key ID must be an integer" })
  @Min(1, { message: "Access key ID must be a positive integer" })
  access_key_id?: number;

  @IsOptional()
  @IsInt({ message: "Main account group ID must be an integer" })
  @Min(1, { message: "Main account group ID must be a positive integer" })
  main_account_group_id?: number;
}
