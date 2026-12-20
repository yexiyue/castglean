import assert from "node:assert/strict";
import { test } from "vitest";
import { progressText, taskProgress } from "../../src/lib/task-progress.ts";

test("zero differs from missing or contradictory measurements", () => {
  for (const [current, total] of [[null, 1], [1,null],[1,0],[0,0], [1,-1], [-1,10], [20,10], [NaN,10],[0,Infinity]]) {
    const metric = taskProgress(current,total);
    assert.equal(metric.value,null);
    assert.equal(progressText(metric.percent,"zh"),null);
  }
  assert.deepEqual(taskProgress(0,8),{value:0,max:8,percent:0});
});

test("rounded labels never turn a start into zero or incomplete work into completion", () => {
  for (const locale of ["zh","en"]) {
    for (const [n,d,label] of [[0,8,"0%"],[1,4e9,"<0.1%"],[1,3,"33.3%"],[999999999,1e9,"99.9%"],[10,10,"100%"]]) {
      assert.equal(progressText(taskProgress(n,d).percent,locale), label);
    }
  }
});
