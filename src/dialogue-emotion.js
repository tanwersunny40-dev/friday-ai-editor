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
    .replace(/[’]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .replace(/\s+/g, " ").trim();
}

function isNegated(transcript, phrase) {
  const index = transcript.indexOf(phrase);
  if (index < 0) return false;
  const before = transcript.slice(Math.max(0, index - 48), index).split(" ").filter(Boolean).slice(-4);
  const after = transcript.slice(index + phrase.length, index + phrase.length + 32).split(" ").filter(Boolean).slice(0, 3);
  const negations = new Set(["not", "never", "no", "dont", "don't", "didnt", "didn't", "cannot", "can't", "नहीं", "मत", "ना"]);
  // Hindi negation commonly follows the emotion phrase ("प्यार नहीं करता").
  // Check the immediate token window explicitly, including joined punctuation.
  const nearby = transcript.slice(Math.max(0, index - 64), index + phrase.length + 48);
  const hasHindiNegation = /(?:नहीं|मत|ना)/u.test(nearby);
  return hasHindiNegation || before.some((word) => negations.has(word)) || after.some((word) => negations.has(word));
}

export function scoreDialogueEmotion(chunks) {
  const source = (Array.isArray(chunks) ? chunks : [])
    .map((chunk) => normalize(chunk?.sourceText || chunk?.text))
    .filter(Boolean);
  const transcript = source.join(" ");
  const hindiNegatedRomantic = /(?:प्यार|मोहब्बत|पसंद)\s*(?:नहीं|मत|ना)\s*(?:करता|करती|करते|है|हूँ|होता|होती)?/u.test(transcript) || /(?:नहीं|मत|ना)\s*(?:प्यार|मोहब्बत|पसंद)/u.test(transcript);
  const scores = { romantic: 0, sad: 0, fight: 0, comedy: 0 };
  const evidence = { romantic: [], sad: [], fight: [], comedy: [] };
  for (const [category, phrases] of Object.entries(PHRASES)) {
    for (const phrase of phrases) {
      const normalizedPhrase = normalize(phrase);
      if (!normalizedPhrase || !transcript.includes(normalizedPhrase) ||
          (category === "romantic" && hindiNegatedRomantic) ||
          isNegated(transcript, normalizedPhrase)) continue;
      // Count each phrase once to stop repeated ASR lines from dominating.
      scores[category] += 1;
      evidence[category].push(phrase);
    }
  }
  // A negated Hindi love statement must not contribute positive romance evidence.\n  if (hindiNegatedRomantic) { scores.romantic = 0; evidence.romantic = []; }\n  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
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
    note: "Dialogue keyword evidence only; sarcasm, negation, speaker intent and full context are not understood."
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
