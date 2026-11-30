import assert from "node:assert/strict";
import { test } from "vitest";
import { blankRuns, isBlankSourceLine } from "../../src/lib/projects/source-whitespace.ts";
test("only whitespace lines collapse; indentation, poetry, ASCII and zero-width content remain source text",()=>{
 for(const text of ["", "\r\n", "　\t \r\n", "\u00a0\n", "\ufeff\r\n"])assert.equal(isBlankSourceLine(text),true);
 for(const text of ["　　正文", "  x\t y", "| 1 | 2 |", "\u200b"])assert.equal(isBlankSourceLine(text),false);
});
test("blank metadata keeps absolute line ranges for compact layout", () => {
 const rows = [
   { line: 27, text: "\r\n" },
   { line: 28, text: "\u00a0\r\n" },
   { line: 29, text: "\t\r\n" },
   { line: 31, text: "正文" },
   { line: 32, text: "\r\n" },
 ];
 assert.deepEqual(blankRuns(rows), [{ from: 27, to: 30 }, { from: 32, to: 33 }]);
 assert.equal(rows[1].text, "\u00a0\r\n");
});
