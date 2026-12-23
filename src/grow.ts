/**
 * How much longer a text of this many characters gets, as a fraction.
 *
 * Follows the table that W3C reproduces from IBM's globalization guidelines
 * (https://www.w3.org/International/articles/article-text-size), at the low end
 * of each range so that a finding is a length translators do reach. (The table
 * has one odd row, 51 to 70 characters growing more than 31 to 50. It is
 * treated like its neighbour.)
 */
export function growthFor(length: number): number {
  if (length <= 10) return 1;
  if (length <= 20) return 0.8;
  if (length <= 30) return 0.6;
  if (length <= 70) return 0.4;
  return 0.3;
}
