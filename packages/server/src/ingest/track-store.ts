import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Where uploads and their transcodes live: <dataDir>/rooms/<roomToken>/tracks/<trackId>/ and
 * <dataDir>/tmp. Rooms exist only in memory, so anything on disk at startup is an orphan and is
 * removed; a room's folder is removed when the room closes (BRIEF §5).
 */
export class TrackStore {
  readonly #root: string;

  constructor(dataDir: string) {
    this.#root = dataDir;
    rmSync(join(this.#root, 'rooms'), { recursive: true, force: true });
    rmSync(join(this.#root, 'tmp'), { recursive: true, force: true });
    mkdirSync(join(this.#root, 'tmp'), { recursive: true });
  }

  /** A fresh private working folder for one upload. */
  workDir(): string {
    return mkdtempSync(join(this.#root, 'tmp', 'upload-'));
  }

  trackDir(roomToken: string, trackId: string): string {
    return join(this.#root, 'rooms', roomToken, 'tracks', trackId);
  }

  /** Moves a finished transcode into the room; replaces nothing that already exists. */
  adopt(workOutDir: string, roomToken: string, trackId: string): string {
    const target = this.trackDir(roomToken, trackId);
    mkdirSync(join(target, '..'), { recursive: true });
    renameSync(workOutDir, target);
    return target;
  }

  discard(dir: string): void {
    rmSync(dir, { recursive: true, force: true });
  }

  removeRoom(roomToken: string): void {
    rmSync(join(this.#root, 'rooms', roomToken), { recursive: true, force: true });
  }
}
