import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import type { JwtPayload } from '../auth/auth.types';
import { CreateVideoDto } from './dto/create-video.dto';
import {
  CreatedVideoResponse,
  PublicVideoResponse,
  VideoDownloadResponse,
  VideoListItem,
  VideosService,
} from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Create a video draft',
    description:
      'Creates the video as a draft (pré-cadastro) with a unique public slug. Upload follows via the multipart handshake endpoints.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created',
    schema: {
      properties: {
        id: { type: 'string', format: 'uuid' },
        slug: { type: 'string' },
        title: { type: 'string' },
        status: { type: 'string', example: 'draft' },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 413,
    description: 'Video exceeds the maximum allowed size',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'contentType outside the supported video MIME types',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreatedVideoResponse> {
    return this.videosService.createDraft(user, dto);
  }

  @Get()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: "List the authenticated user's channel videos",
    description:
      'Returns the videos of the channel owned by the current user, newest first.',
  })
  @ApiResponse({
    status: 200,
    description: 'Channel videos',
    schema: {
      type: 'array',
      items: {
        properties: {
          id: { type: 'string', format: 'uuid' },
          slug: { type: 'string' },
          title: { type: 'string' },
          status: { type: 'string' },
          durationSeconds: { type: 'integer', nullable: true },
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  list(@CurrentUser() user: JwtPayload): Promise<VideoListItem[]> {
    return this.videosService.listByChannel(user);
  }

  @Public()
  @Get(':slug')
  @ApiOperation({
    summary: 'Get public video metadata',
    description:
      'Public video metadata with presigned playback artifacts. playlistUrl is only present when the video status is ready.',
  })
  @ApiResponse({
    status: 200,
    description: 'Video metadata',
    schema: {
      properties: {
        id: { type: 'string', format: 'uuid' },
        slug: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string', nullable: true },
        status: { type: 'string' },
        durationSeconds: { type: 'integer', nullable: true },
        width: { type: 'integer', nullable: true },
        height: { type: 'integer', nullable: true },
        thumbnailUrl: { type: 'string' },
        playlistUrl: { type: 'string' },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getBySlug(@Param('slug') slug: string): Promise<PublicVideoResponse> {
    return this.videosService.getBySlugPublic(slug);
  }

  @Public()
  @Get(':slug/download')
  @ApiOperation({
    summary: 'Get a presigned download URL for the original file',
    description:
      'Returns a short-lived presigned URL with attachment disposition. Requires the video status to be ready.',
  })
  @ApiResponse({
    status: 200,
    description: 'Download URL',
    schema: {
      properties: {
        downloadUrl: { type: 'string' },
        expiresIn: { type: 'integer' },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready for download yet',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  downloadBySlug(@Param('slug') slug: string): Promise<VideoDownloadResponse> {
    return this.videosService.getDownloadBySlug(slug);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Delete a video',
    description:
      "Removes the video's storage artifacts and the database row. Only the channel owner can delete.",
  })
  @ApiResponse({ status: 204, description: 'Video deleted' })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'Authenticated user does not own the video',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  delete(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.videosService.deleteVideo(id, user);
  }
}
