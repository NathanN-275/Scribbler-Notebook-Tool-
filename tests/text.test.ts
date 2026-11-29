import { describe, expect, it } from "vitest";
import { wrapText } from "../lib/text";

// Every character is 10 units wide.
const measure = (value: string) => value.length * 10;

describe("wrapText", () => {
  it("keeps short text on one line", () => {
    expect(wrapText("hello world", 200, measure)).toEqual(["hello world"]);
  });

  it("wraps between words and drops the hanging space", () => {
    expect(wrapText("hello world again", 120, measure)).toEqual(["hello world", "again"]);
  });

  it("keeps explicit newlines and empty lines", () => {
    expect(wrapText("one\n\ntwo", 200, measure)).toEqual(["one", "", "two"]);
  });

  it("breaks a word that is longer than the line", () => {
    expect(wrapText("abcdefghij", 40, measure)).toEqual(["abcd", "efgh", "ij"]);
  });

  it("keeps runs of spaces inside a line", () => {
    expect(wrapText("a   b", 200, measure)).toEqual(["a   b"]);
  });
});
