import test from "node:test";
import assert from "node:assert/strict";
import quality from "../production-quality.js";

const checks = [
  { id: 1, workpiece_id: 10, result: "failed", note: "กลีบเบี้ยว", checked_at: "2026-12-27T02:00:00.000Z" },
  { id: 2, workpiece_id: 11, result: "passed", note: "ชิ้นอื่น", checked_at: "2026-12-28T02:00:00.000Z" },
  { id: 3, workpiece_id: 10, result: "rework", note: "แก้ปลายกลีบ", checked_at: "2026-12-28T03:00:00.000Z" },
  { id: 4, workpiece_id: 10, result: "passed", note: "", checked_at: "2026-12-28T04:00:00.000Z" }
];

test("quality history is scoped to the requested workpiece and newest inspection appears first", () => {
  const history = quality.buildQualityHistory(10, checks);
  assert.equal(history.length, 3);
  assert.deepEqual(history.map(item => item.id), [4, 3, 1]);
});

test("quality history retains each result and its inspection note", () => {
  const history = quality.buildQualityHistory(10, checks);
  assert.equal(history[0].resultLabel, "ผ่าน QC");
  assert.equal(history[0].note, "");
  assert.equal(history[1].resultLabel, "ส่งแก้ไขงาน");
  assert.equal(history[1].note, "แก้ปลายกลีบ");
  assert.equal(history[2].resultLabel, "ไม่ผ่าน QC");
  assert.equal(history[2].note, "กลีบเบี้ยว");
});

test("inspection timestamps are presented in the Thailand time zone", () => {
  const history = quality.buildQualityHistory(10, checks);
  assert.equal(history[0].checkedAt, "2026-12-28T04:00:00.000Z");
  assert.match(history[0].checkedAtLabel, /28 ธ\.ค\. 2569/);
});

test("missing timestamps and unknown result codes are safe to display", () => {
  const history = quality.buildQualityHistory(10, [
    { id: 5, workpiece_id: 10, result: "unexpected", note: null, checked_at: "invalid" }
  ]);
  assert.equal(history[0].resultLabel, "ไม่ทราบผล");
  assert.equal(history[0].note, "");
  assert.equal(history[0].checkedAt, null);
  assert.equal(history[0].checkedAtLabel, "ไม่ระบุเวลา");
});

test("empty or malformed quality history returns an empty list", () => {
  assert.deepEqual(quality.buildQualityHistory(10, null), []);
  assert.deepEqual(quality.buildQualityHistory(10, []), []);
});
