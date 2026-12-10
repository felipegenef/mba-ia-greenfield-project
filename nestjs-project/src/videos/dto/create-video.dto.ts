import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
} from 'class-validator';
import { ALLOWED_VIDEO_MIME_TYPES } from '../video-mime.util';

export class CreateVideoDto {
  @ApiProperty({ description: 'Video title', minLength: 1, maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @Length(1, 255)
  title: string;

  @ApiPropertyOptional({ description: 'Video description', type: String })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({
    description: 'Name of the local file the client will upload',
    example: 'my-video.mp4',
  })
  @IsString()
  @IsNotEmpty()
  fileName: string;

  @ApiProperty({
    description: 'MIME type of the file',
    enum: ALLOWED_VIDEO_MIME_TYPES,
    example: 'video/mp4',
  })
  @IsString()
  @IsNotEmpty()
  contentType: string;

  @ApiProperty({
    description: 'File size in bytes (max 10GB)',
    example: 1073741824,
  })
  @IsInt()
  @IsNotEmpty()
  sizeBytes: number;
}
