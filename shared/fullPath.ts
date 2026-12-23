/**
 * Whether the text is a folder's full path: a Windows drive or share, or a path from the root. A
 * project's name or a relative path is not, and the server refuses it as a folder.
 */
export function isFullPath(text: string): boolean {
  return /^([A-Za-z]:)?[\\/]/.test(text.trim());
}
