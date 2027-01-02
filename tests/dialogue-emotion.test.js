import test from "node:test";
import assert from "node:assert/strict";
import { scoreDialogueEmotion, dialogueStyleWarning } from "../src/dialogue-emotion.js";

test("dialogue emotion detects repeated sad phrases without counting ASR repeats as extra evidence", () => {
  const result = scoreDialogueEmotion([
    { sourceText: "I miss you. Goodbye forever." },
    { sourceText: "I miss you. I miss you." }
  ]);
  assert.equal(result.category, "sad");
  assert.equal(result.scores.sad, 2);
});

test("Hindi romantic dialogue is recognized", () => {
  const result = scoreDialogueEmotion([
    { sourceText: "मैं तुमसे प्यार करता हूँ। मेरी जान, साथ रहना।" }
  ]);
  assert.equal(result.category, "romantic");
  assert.ok(result.scores.romantic >= 2);
});

test("fight dialogue receives a warning when a different edit style was selected", () => {
  const result = dialogueStyleWarning([
    { sourceText: "तैयार हो जा। तुझे मार दूंगा।" }
  ], "romantic");
  assert.equal(result.category, "fight");
  assert.match(result.warning, /lean fight/);
});

test("ambiguous or neutral dialogue does not force a category", () => {
  const result = scoreDialogueEmotion([{ sourceText: "We should go home now." }]);
  assert.equal(result.category, "uncertain");
  assert.equal(result.confidence, "ambiguous");
});

test("dialogue evidence does not override visual choice when selected style matches", () => {
  const result = dialogueStyleWarning([
    { sourceText: "I love you. Stay with me." }
  ], "romantic");
  assert.equal(result.warning, "");
});


test("negated emotion phrases are not treated as positive emotion evidence", () => {
  const english = scoreDialogueEmotion([{ sourceText: "I do not love you. I don't miss you." }]);
  assert.equal(english.category, "uncertain");
  assert.equal(english.matchedPhrases, 0);
});

test("Hindi negation after a phrase blocks a false romantic match", () => {
  const hindi = scoreDialogueEmotion([{ sourceText: "मैं तुमसे प्यार नहीं करता।" }]);
  assert.equal(hindi.category, "uncertain");
  assert.equal(hindi.matchedPhrases, 0);
});

test("Hindi negation is local and does not cancel a separate positive phrase", () => {
  const result = scoreDialogueEmotion([{ sourceText: "मैं तुमसे प्यार नहीं करता। लेकिन मेरी जान, तुम खास हो।" }]);
  assert.equal(result.scores.romantic, 2);
  assert.equal(result.category, "romantic");
});

test("an unrelated later Hindi negation does not cancel earlier English emotion", () => {
  const result = scoreDialogueEmotion([{ sourceText: "I love you. वह नहीं आया।" }]);
  assert.equal(result.scores.romantic, 1);
  assert.equal(result.category, "uncertain");
});
