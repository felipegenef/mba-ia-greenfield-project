import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface TestVideoOptions {
  durationSeconds?: number;
  width?: number;
  height?: number;
}

/**
 * Generates a real tiny mp4 with the container's ffmpeg (lavfi testsrc) so
 * integration suites exercise real transcoding:
 * `ffmpeg -f lavfi -i testsrc=duration=2:size=1280x720:rate=30 -pix_fmt yuv420p -c:v libx264 <path>`.
 * The parent directory must already exist.
 */
export async function generateTestVideo(
  filePath: string,
  options: TestVideoOptions = {},
): Promise<void> {
  const durationSeconds = options.durationSeconds ?? 2;
  const width = options.width ?? 1280;
  const height = options.height ?? 720;

  await mkdir(dirname(filePath), { recursive: true });
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc=duration=${durationSeconds}:size=${width}x${height}:rate=30`,
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      filePath,
    ],
    { maxBuffer: 10 * 1024 * 1024 },
  );
}

/** Removes a generated fixture file (or whole fixture directory), tolerating absence. */
export async function removeTestVideo(targetPath: string): Promise<void> {
  await rm(targetPath, { recursive: true, force: true });
}
