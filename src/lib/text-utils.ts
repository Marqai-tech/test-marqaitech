/**
 * Truncates a string to maxLen code points without splitting surrogate pairs
 * (astral characters such as emoji), then appends an ellipsis when truncated.
 *
 * String.prototype.substring operates on UTF-16 code units, so cutting at a
 * fixed index can split a 4-byte emoji into lone surrogates which render as
 * "�" on the receiving side.
 */
export function truncateSafely(input: string, maxLen: number): string {
  if (!input) return '';
  const chars = Array.from(input); // code points, not UTF-16 units
  if (chars.length <= maxLen) return input;
  return chars.slice(0, maxLen).join('') + '…';
}
