// Lightweight dialogue-emotion evidence from Whisper transcripts.
// This is a transparent lexical signal, not a trained emotion model. It is
// deliberately conservative: ambiguous dialogue should not overrule visual AI.
const PHRASES = {
  sad: [
    "i miss you", "goodbye forever", "i am sorry", "i'm sorry", "dont leave me",
    "don't leave me", "i lost", "i failed", "i hate myself", "why did you leave",
    "i will never see", "never come back", "forgive me", "rest in peace",
    "मुझे माफ", "मुझे छोड़", "अलविदा", "मैं हार गया", "मैं हार गई",
    "तुम चले गए", "तुम चली गई", "याद आती", "मर गया", "मर गई", "दर्द", "अकेला", "अकेली",
    "रो मत", "मत जाओ", "कभी वापस"
  ],
  romantic: [
    "i love you", "i like you", "be with me", "marry me", "my love",
    "i missed you", "you are special", "you mean everything", "stay with me",
    "मैं तुमसे प्यार", "मुझे तुम पसंद", "तुम खास हो", "साथ रहना", "मेरी जान",
    "तुमसे मोहब्बत", "प्यार करता", "प्यार करती", "दिल की बात"
  ],
  fight: [
    "i will kill you", "bring it on", "you are dead", "prepare to die",
    "i'll defeat you", "i will defeat you", "get out of my way", "attack",
    "fight me", "i won't forgive", "तुझे मार", "तुम्हें मार", "लड़ने आ",
    "तैयार हो जा", "खत्म कर दूंगा", "खत्म कर दूंगी", "हार नहीं मानूंगा",
    "वार कर", "बचकर दिखा"
  ],
  comedy: [
    "what the hell", "are you serious", "you idiot", "no way", "what happened",
    "just kidding", "that was stupid", "shut up", "haha", "hahaha", "lol",
    "क्या", "ये क्या", "पागल हो", "बेवकूफ", "मजाक कर", "हाहाहा", "अरे यार",
    "गजब", "क्या बकवास"
  ]
};

function normalize(text) {
  return String(text || "").normalize("NFC").toLocaleLowerCase()
    .replace(/[’]/g, "'").replace(/[^\p{L}\p{M}\p{N}' ]+/gu, " ")
    .replace(/\s+/g, " ").trim();
}

function isNegated(transcript, phrase) {
  const index = transcript.indexOf(phrase);
  if (index < 0) return false;
  const before = transcript.slice(0, index).trim().split(" ").filter(Boolean).slice(-3);
  const after = transcript.slice(index + phrase.length).trim().split(" ").filter(Boolean).slice(0, 3);
  const englishNegations = new Set(["not", "never", "no", "dont", "don't", "didnt", "didn't", "cannot", "can't", "isnt", "isn't", "wasnt", "wasn't"]);
  const hindiNegations = new Set(["नहीं", "मत", "ना"]);
  // Only inspect tokens directly attached to the matched phrase. A negation
  // elsewhere in the same Whisper segment must not cancel unrelated dialogue.
  const englishBefore = before.slice(-2).some((word) => englishNegations.has(word));
  const englishAfter = after.slice(0, 2).some((word) => englishNegations.has(word));
  const hindiBefore = before.slice(-1).some((word) => hindiNegations.has(word));
  const hindiAfter = after.slice(0, 1).some((word) => hindiNegations.has(word));
  return englishBefore || englishAfter || hindiBefore || hindiAfter;
}

export function scoreDialogueEmotion(chunks) {
  const source = (Array.isArray(chunks) ? chunks : [])
    .map((chunk) => normalize(chunk?.sourceText || chunk?.text))
    .filter(Boolean);
  const scores = { romantic: 0, sad: 0, fight: 0, comedy: 0 };
  const evidence = { romantic: [], sad: [], fight: [], comedy: [] };
  for (const [category, phrases] of Object.entries(PHRASES)) {
    for (const phrase of phrases) {
      const normalizedPhrase = normalize(phrase);
      if (!normalizedPhrase) continue;
      // Evaluate each Whisper segment independently: a negation in a later,
      // unrelated sentence must not cancel an earlier emotional statement.
      const matched = source.some((segment) =>
        segment.includes(normalizedPhrase) && !isNegated(segment, normalizedPhrase)
      );
      if (!matched) continue;
      // Each phrase contributes at most once across the complete transcript.
      scores[category] += 1;
      evidence[category].push(phrase);
    }
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const total = ranked.reduce((sum, [, value]) => sum + value, 0);
  const best = ranked[0];
  const second = ranked[1];
  const margin = best[1] - (second?.[1] || 0);
  const category = best[1] >= 2 && margin >= 1 ? best[0] : "uncertain";
  return {
    category,
    scores,
    evidence,
    matchedPhrases: total,
    confidence: best[1] >= 3 && margin >= 2 ? "strong-lexical-evidence"
      : best[1] >= 2 && margin >= 1 ? "tentative-lexical-evidence" : "ambiguous",
    note: "Time-localized Whisper phrase evidence only; sarcasm, speaker identity, tone of voice and full story context are not understood."
  };
}

export function dialogueStyleWarning(chunks, selectedStyle) {
  const result = scoreDialogueEmotion(chunks);
  if (!["romantic", "sad", "fight", "comedy"].includes(selectedStyle)) return { ...result, warning: "" };
  if (result.category === "uncertain" || result.matchedPhrases < 2) {
    return { ...result, warning: "Dialogue emotion was inconclusive; the visual scene selection was not changed." };
  }
  if (result.category !== selectedStyle) {
    return {
      ...result,
      warning: "Dialogue cues lean " + result.category + " while the selected edit style is " + selectedStyle +
        ". Please review these clips: keyword analysis can miss sarcasm and context."
    };
  }
  return { ...result, warning: "" };
}
