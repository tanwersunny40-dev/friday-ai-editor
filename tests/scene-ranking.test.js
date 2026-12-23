import test from "node:test";
import assert from "node:assert/strict";
import { selectNonOverlappingScenes } from "../src/ai-analyzer.js";

test("selectNonOverlappingScenes enforces minimum gap and sorts chronologically", () => {
  const scenes = [
    { time: 10, selectedStyleScore: 0.9 },
    { time: 12, selectedStyleScore: 0.85 },
    { time: 30, selectedStyleScore: 0.8 },
    { time: 4, selectedStyleScore: 0.75 }
  ];

  const picked = selectNonOverlappingScenes(scenes, 3, 4);
  assert.deepEqual(
    picked.map((s) => s.time),
    [4, 10, 30]
  );
});

test("selectNonOverlappingScenes returns fewer items if distinct candidates are scarce", () => {
  const scenes = [
    { time: 5, selectedStyleScore: 0.9 },
    { time: 6, selectedStyleScore: 0.8 }
  ];

  const picked = selectNonOverlappingScenes(scenes, 5, 5);
  assert.equal(picked.length, 1);
});
