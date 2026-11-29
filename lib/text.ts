// Text box metrics in page units (the page is 800 × 1040). The editor CSS in app/globals.css uses the same
// numbers, so text wraps the same way on screen, at every window size, and in exported PDFs.
export const textFontSize = 20;
export const textLineHeight = 1.35;
export const textPaddingX = 7.5;
export const textPaddingY = 5;
export const textFontFamily = "Arial, sans-serif";

/**
 * Splits text into lines no wider than `maxWidth`, following CSS `white-space: pre-wrap` and
 * `overflow-wrap: anywhere`: newlines are kept, spaces at a soft break hang off the line end, and a word
 * too long for one line is broken between characters.
 */
export function wrapText(text: string, maxWidth: number, measure: (value: string) => number) {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    const pushBrokenWord = (word: string) => {
      for (const character of word) {
        if (line.trim() && measure(line + character) > maxWidth) {
          lines.push(line.trimEnd());
          line = "";
        }
        line += character;
      }
    };
    for (const token of paragraph.match(/\S+|\s+/g) ?? []) {
      if (!token.trim()) { line += token; continue; }
      if (measure(line + token) <= maxWidth) { line += token; continue; }
      if (line.trim()) {
        lines.push(line.trimEnd());
        line = "";
      }
      if (measure(line + token) <= maxWidth) line += token;
      else pushBrokenWord(token);
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
