import * as path from 'node:path';

/** Converts an absolute fs path to a workspace-relative path with forward slashes.
 *  Paths outside the workspace stay absolute (with forward slashes). */
export function toRelative(root: string, abs: string, platform: NodeJS.Platform = process.platform): string {
  const impl = platform === 'win32' ? path.win32 : path.posix;
  const rel = impl.relative(root, abs);
  const outside = rel === '' ? false : rel.startsWith('..') || impl.isAbsolute(rel);
  const result = outside ? abs : rel === '' ? '.' : rel;
  return result.replace(/\\/g, '/');
}

/** Resolves a user-supplied path (relative to the workspace or absolute) to an absolute fs path. */
export function toAbsolute(root: string, input: string, platform: NodeJS.Platform = process.platform): string {
  const impl = platform === 'win32' ? path.win32 : path.posix;
  let p = input.trim();
  if (p.startsWith('file://')) p = decodeURIComponent(new URL(p).pathname).replace(/^\/([a-zA-Z]:)/, '$1');
  if (platform === 'win32') p = p.replace(/\//g, '\\');
  return impl.isAbsolute(p) ? impl.normalize(p) : impl.resolve(root, p);
}

/** True if `abs` is inside (or equal to) `root`. Case-insensitive on Windows. */
export function isInside(root: string, abs: string, platform: NodeJS.Platform = process.platform): boolean {
  const impl = platform === 'win32' ? path.win32 : path.posix;
  const rel = impl.relative(root, abs);
  return rel === '' || (!rel.startsWith('..') && !impl.isAbsolute(rel));
}
