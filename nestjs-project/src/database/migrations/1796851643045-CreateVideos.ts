import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateVideos1796851643045 implements MigrationInterface {
  name = 'CreateVideos1796851643045';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // uuid_generate_v4() lives in the uuid-ossp extension, already created by
    // the first migration in the chain (self-contained pristine volume).
    await queryRunner.query(
      `CREATE TABLE "videos" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "channel_id" uuid NOT NULL, "title" character varying(255) NOT NULL, "description" text, "slug" character varying(160) NOT NULL, "status" character varying(20) NOT NULL DEFAULT 'draft', "upload_id" character varying(256), "upload_parts_count" integer, "original_key" character varying(512), "original_mime_type" character varying(100), "original_size_bytes" bigint, "thumbnail_key" character varying(512), "hls_playlist_key" character varying(512), "duration_seconds" integer, "width" integer, "height" integer, "error_message" text, "processing_started_at" TIMESTAMPTZ, "uploaded_at" TIMESTAMPTZ, "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(), CONSTRAINT "UQ_videos_slug" UNIQUE ("slug"), CONSTRAINT "CHK_videos_status" CHECK ("status" IN ('draft', 'processing', 'ready', 'error')), CONSTRAINT "PK_videos_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_videos_channel_id" ON "videos" ("channel_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_videos_status_processing_started_at" ON "videos" ("status", "processing_started_at") `,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" ADD CONSTRAINT "FK_videos_channel_id" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "videos" DROP CONSTRAINT "FK_videos_channel_id"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_videos_status_processing_started_at"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_videos_channel_id"`);
    await queryRunner.query(`DROP TABLE "videos"`);
  }
}
