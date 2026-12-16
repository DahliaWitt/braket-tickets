import fs from 'node:fs';
import path from 'node:path';

// Several build, typecheck and test processes can mirror into the same
// generated directory at once. Nothing here deletes the destination directory
// or truncates a file in place, so a concurrent reader (an `ng build` copying
// assets, another mirror) never sees a missing or half-written file. When the
// output is already current, a run writes nothing.

const TEMP_SUFFIX = '.mirror-tmp';

function isTempFile(name: string): boolean {
  return name.startsWith('.') && name.endsWith(TEMP_SUFFIX);
}

/**
 * Writes `contents` to `filePath` unless the file already holds exactly that.
 * The new contents go to a temp file in the same directory and are renamed
 * into place, so readers see the old file or the new one, never a partial one.
 */
export function writeFileIfChanged(
  filePath: string,
  contents: string | Buffer,
): boolean {
  const next = typeof contents === 'string' ? Buffer.from(contents) : contents;
  try {
    if (fs.readFileSync(filePath).equals(next)) return false;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, {recursive: true});
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}-${Math.random().toString(36).slice(2)}${TEMP_SUFFIX}`,
  );
  try {
    fs.writeFileSync(tempPath, next);
    fs.renameSync(tempPath, filePath);
  } finally {
    fs.rmSync(tempPath, {force: true});
  }
  return true;
}

export interface MirrorDirectoryOptions {
  /**
   * Called with each source path relative to `srcDir`. Return false to skip
   * it; for a directory that skips everything under it.
   */
  include?: (relPath: string) => boolean;
  /** Rewrites a file's contents before it lands in `destDir`. */
  transform?: (relPath: string, contents: Buffer) => Buffer;
}

/**
 * Makes `destDir` hold exactly the included files of `srcDir`, following
 * symlinks. Changed files are replaced atomically and stale entries removed;
 * `destDir` itself is never deleted.
 */
export function mirrorDirectory(
  srcDir: string,
  destDir: string,
  options: MirrorDirectoryOptions = {},
): void {
  const {include = () => true, transform} = options;
  const wantedFiles = new Set<string>();
  const wantedDirs = new Set<string>();

  const copyTree = (relDir: string): void => {
    fs.mkdirSync(path.join(destDir, relDir), {recursive: true});
    for (const name of fs.readdirSync(path.join(srcDir, relDir))) {
      // The source can itself be a mirror target that another process is writing.
      if (isTempFile(name)) continue;
      const relPath = path.join(relDir, name);
      if (!include(relPath)) continue;
      const srcPath = path.join(srcDir, relPath);
      if (fs.statSync(srcPath).isDirectory()) {
        wantedDirs.add(relPath);
        copyTree(relPath);
        continue;
      }
      wantedFiles.add(relPath);
      const contents = fs.readFileSync(srcPath);
      writeFileIfChanged(
        path.join(destDir, relPath),
        transform ? transform(relPath, contents) : contents,
      );
    }
  };

  const removeStale = (relDir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(destDir, relDir), {
        withFileTypes: true,
      });
    } catch (error: unknown) {
      // A concurrent mirror already removed this stale directory.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      // Another process may be about to rename this temp file into place.
      if (isTempFile(entry.name)) continue;
      const relPath = path.join(relDir, entry.name);
      if (entry.isDirectory() && wantedDirs.has(relPath)) {
        removeStale(relPath);
      } else if (!entry.isDirectory() && wantedFiles.has(relPath)) {
        continue;
      } else {
        fs.rmSync(path.join(destDir, relPath), {recursive: true, force: true});
      }
    }
  };

  copyTree('');
  removeStale('');
}
