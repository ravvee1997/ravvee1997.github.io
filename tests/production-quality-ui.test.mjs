import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const planner = readFileSync(new URL("../production-planner.html", import.meta.url), "utf8");

test("workpiece cards render the full inspection history instead of only the latest QC note", () => {
  assert.match(planner, /buildQualityHistory\(w\.id,\s*d\.production_workpiece_quality_checks\s*\|\|\s*\[\]\)/);
  assert.match(planner, /pp-qc-history/);
  assert.match(planner, /ประวัติ QC/);
  assert.match(planner, /checkedAtLabel/);
  assert.match(planner, /resultLabel/);
});

test("QC inspection captures the owner's note and requires a reason for failed or rework results", () => {
  assert.match(planner, /window\.prompt\(notePrompt,\s*""\)/);
  assert.match(planner, /result !== "passed" && !note\.trim\(\)/);
  assert.match(planner, /action:"record_workpiece_qc",workpiece_id:workpieceId,result,note:note\.trim\(\)/);
});

test("QC history notes are HTML-escaped before rendering", () => {
  assert.match(planner, /ppEscape\(check\.note\)/);
  assert.match(planner, /ppEscape\(check\.resultLabel\)/);
  assert.match(planner, /ppEscape\(check\.checkedAtLabel\)/);
});
