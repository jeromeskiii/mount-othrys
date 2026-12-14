import { link, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Errnos a filesystem returns when it has no hard links.
 *
 * exFAT, which macOS mounts for many external disks, answers ENOTSUP; some
 * network mounts answer EPERM or EXDEV. The repository's own docs already
 * treat exFAT volumes as supported workdirs.
 */
const NO_HARDLINKS = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'])

/**
 * Create `finalName` with `data`, never replacing an existing file.
 *
 * A temporary file plus `link` is atomic and fails with EEXIST when the final
 * name exists, which is how evidence files refuse to be overwritten. On a
 * volume without hard links the write uses an exclusive create (`wx`) instead:
 * also atomic, and also EEXIST on a duplicate.
 */
export async function writeExclusive(
  directory: string,
  temporaryName: string,
  finalName: string,
  data: string,
  mode = 0o600,
  linkFile: typeof link = link,
): Promise<void> {
  const temporary = join(directory, temporaryName)
  const target = join(directory, finalName)
  try {
    await writeFile(temporary, data, { mode })
    try {
      await linkFile(temporary, target)
    } catch (error) {
      if (!NO_HARDLINKS.has((error as NodeJS.ErrnoException).code ?? '')) throw error
      await writeFile(target, data, { flag: 'wx', mode })
    }
  } finally {
    await rm(temporary, { force: true })
  }
}
