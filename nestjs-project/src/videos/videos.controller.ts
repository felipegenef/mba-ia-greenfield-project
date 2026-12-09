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
import { CompleteUploadDto } from './dto/complete-upload.dto';
import {
  CreatedVideoResponse,
  PublicVideoResponse,
  VideoDownloadResponse,
  VideoListItem,
  VideosService,
} from './videos.service';
import {
  CompletedUploadResponse,
  VideosUploadsService,
  type UploadHandshakeResponse,
} from './videos-uploads.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videosService: VideosService,
    private readonly uploadsService: VideosUploadsService,
  ) {}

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

  @Post(':id/upload')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Open the multipart upload session',
    description:
      'Creates the multipart session in MinIO and returns one presigned URL per part. The client PUTs each part directly to MinIO and collects the ETag headers. Idempotent while the video is a draft: an open session is reused and re-presigned.',
  })
  @ApiResponse({
    status: 200,
    description: 'Multipart session open with presigned part URLs',
    schema: {
      properties: {
        uploadId: { type: 'string' },
        key: { type: 'string' },
        parts: {
          type: 'array',
          items: {
            properties: {
              partNumber: { type: 'integer' },
              url: { type: 'string' },
            },
          },
        },
      },
    },
  })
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
  @ApiResponse({
    status: 409,
    description: 'Video is not in the draft state',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  startUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<UploadHandshakeResponse> {
    return this.uploadsService.startUpload(id, user);
  }

  @Post(':id/upload/complete')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete the multipart upload',
    description:
      'Validates the part list, completes the multipart session, records the real object size, moves the video to processing and publishes the processing job after the commit.',
  })
  @ApiResponse({
    status: 200,
    description: 'Video is processing',
    schema: {
      properties: {
        id: { type: 'string', format: 'uuid' },
        slug: { type: 'string' },
        status: { type: 'string', example: 'processing' },
      },
    },
  })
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
  @ApiResponse({
    status: 409,
    description: 'No open session or video not in the draft state',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'Part list invalid (empty, count mismatch, not ascending or missing ETags)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompletedUploadResponse> {
    return this.uploadsService.completeUpload(id, user, dto.parts);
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
