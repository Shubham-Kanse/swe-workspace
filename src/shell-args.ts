/** Quote a single argument for the POSIX shell used by the local task runner. */
export function quoteShellArg(value: string): string {
  return `'${value.replace(/'/g, "'\"'\"'")}'`;
}
