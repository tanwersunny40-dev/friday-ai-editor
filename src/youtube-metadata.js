const STYLE_LABELS = {
  romantic: "Romantic Anime",
  sad: "Emotional Anime",
  fight: "Anime Fight",
  comedy: "Anime Comedy",
  mixed: "Anime Highlights",
  normal: "Normal Video"
};

const STOP_WORDS = new Set(["video", "movie", "final", "export", "edited", "edit", "output", "friday", "copy"]);

function cleanSourceName(value) {
  const raw = String(value || "").replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!raw || /^(video|movie|screen recording|untitled|new video|friday highlights)$/i.test(raw)) return "";
  return raw.slice(0, 55);
}

function sourceTags(sourceName) {
  return sourceName.toLowerCase().split(/[^a-z0-9]+/).filter(word =>
    word.length >= 3 && !STOP_WORDS.has(word)
  ).slice(0, 8);
}

export function buildYoutubeMetadata({ sourceName, style, analysis }) {
  const selectedStyle = STYLE_LABELS[style] ? style : "mixed";
  const ranked = Array.isArray(analysis?.ranking)
    ? [...analysis.ranking].filter(item => STYLE_LABELS[item.category] && item.category !== "mixed")
        .sort((a, b) => Number(b.score || 0) - Number(a.score || 0))
    : [];
  const dominant = selectedStyle === "normal" ? "other" : selectedStyle === "mixed" ? (ranked[0]?.category || "mixed") : selectedStyle;
  const styleLabel = selectedStyle === "mixed"
    ? (dominant === "mixed" ? "Anime Highlights" : STYLE_LABELS[dominant])
    : STYLE_LABELS[selectedStyle];
  const source = cleanSourceName(sourceName);
  const title = (source ? source + " | " + styleLabel + " Highlights" : styleLabel + " Highlights | Friday AI")
    .replace(/\s+/g, " ").slice(0, 100);

  const rankingLine = ranked.slice(0, 3)
    .map(item => item.category + " visual match " + Math.max(0, Math.min(100, Math.round(Number(item.score) || 0))) + "%")
    .join(", ");
  const description = [
    title,
    "",
    "Friday AI selected and edited these highlight moments.",
    "Editing style: " + styleLabel + ".",
    rankingLine ? "Visual analysis: " + rankingLine + "." : "",
    source ? "Source: " + source + "." : "",
    "",
    "Subscribe for more edits and highlights.",
    "#FridayAI #" + (dominant === "fight" ? "AnimeFight" : dominant === "romantic" ? "AnimeRomance" : dominant === "sad" ? "AnimeEmotional" : dominant === "comedy" ? "AnimeComedy" : "VideoHighlights"),
    (selectedStyle === "normal" ? "#VideoHighlights #Highlights" : "#AnimeEdit #Highlights")
  ].filter(Boolean).join("\n").slice(0, 5000);

  const baseTags = selectedStyle === "normal"
    ? ["Friday AI", "video highlights", "video edit", "normal video", "general highlights"]
    : ["Friday AI", "video highlights", "video edit", "anime edit"];
  const tags = [...new Set([
    ...baseTags,
    styleLabel.toLowerCase(),
    ...(dominant === "other" ? [] : [dominant]),
    ...sourceTags(source)
  ])].filter(tag => tag.length <= 30);
  let safeTags = [];
  for (const tag of tags) {
    if (safeTags.length >= 30) break;
    if ((safeTags.join(",").length + tag.length + (safeTags.length ? 1 : 0)) > 500) continue;
    safeTags.push(tag);
  }
  return { title, description, tags: safeTags.join(", "), dominantStyle: dominant, styleLabel };
}
\n\nexport function parseYoutubeTags(value) {\n  const tags = String(value || "").split(",").map(tag => tag.trim()).filter(Boolean);\n  if (tags.length > 30) throw new Error("YouTube allows up to 30 tags per video.");\n  if (tags.some(tag => tag.length > 30)) throw new Error("Each YouTube tag must be 30 characters or fewer.");\n  if (tags.join(",").length > 500) throw new Error("All YouTube tags combined must be 500 characters or fewer.");\n  return tags;\n}\n