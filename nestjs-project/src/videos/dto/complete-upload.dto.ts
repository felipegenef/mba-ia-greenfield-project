import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class CompletePartDto {
  @ApiProperty({ description: "ETag returned by MinIO on the part's PUT" })
  @IsString()
  @IsNotEmpty()
  etag: string;

  @ApiProperty({ description: '1-based part number', minimum: 1 })
  @IsInt()
  @Min(1)
  partNumber: number;
}

export class CompleteUploadDto {
  @ApiProperty({ type: [CompletePartDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => CompletePartDto)
  parts: CompletePartDto[];
}
