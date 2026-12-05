import { readFileSync, statSync } from "node:fs";

/**
 * Reads a secret either from `<NAME>_FILE` (preferred: a root-only file or a container
 * secret, which never shows up in `docker inspect` or a process listing) or from `<NAME>`.
 */
export function readSecret(name: string, source: Record<string, string | undefined> = process.env): string | undefined {
  const file = source[`${name}_FILE`];
  if (file) {
    const mode = statSync(file).mode & 0o777;
    if (mode & 0o007) throw new Error(`${name}_FILE (${file}) is readable by everyone on this host; restrict it with chmod 600`);
    const value = readFileSync(file, "utf8").trim();
    if (!value) throw new Error(`${name}_FILE (${file}) is empty`);
    return value;
  }
  const value = source[name]?.trim();
  return value ? value : undefined;
}
