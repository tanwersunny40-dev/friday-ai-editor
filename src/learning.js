const STORAGE_KEY = "friday-ai-correction-memory-v1";
const CATEGORIES = ["romantic", "sad", "fight", "comedy", "other"];
const MAX_EXAMPLES = 40;
const MAX_DISTANCE = 0.045;

function validCategory(value) {
  return CATEGORIES.includes(value);
}

function scoreVector(scene) {
  const vector = {};
  for (const category of CATEGORIES) {
    const item = (scene?.predictions || []).find((entry) =>
      (entry.category || entry.label) === category
    );
    vector[category] = Number(item?.score) || 0;
  }
  return vector;
}

function validExample(item) {
  if (!item || !validCategory(item.category) || !item.vector) return false;
  return CATEGORIES.every((category) =>
    Number.isFinite(Number(item.vector[category])) &&
    Number(item.vector[category]) >= 0 &&
    Number(item.vector[category]) <= 1.5
  );
}

export function readCorrectionMemory(storage) {
  try {
    const target = storage || globalThis.localStorage;
    const parsed = JSON.parse(target?.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter(validExample).slice(-MAX_EXAMPLES) : [];
  } catch {
    return [];
  }
}

export function rememberCorrection(memory, scene, category, storage) {
  if (!validCategory(category) || !scene || !Array.isArray(scene.predictions)) return memory || [];
  const example = {
    category,
    sourceCategory: scene.modelCategory || scene.category,
    vector: scoreVector(scene)
  };
  const next = [...(Array.isArray(memory) ? memory : []), example]
    .filter(validExample)
    .slice(-MAX_EXAMPLES);
  try {
    const target = storage || globalThis.localStorage;
    target?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Private browsing or storage limits must not block video editing.
  }
  return next;
}

export function applyLearnedCorrections(result, memory = []) {
  if (!result || !Array.isArray(result.scenes) || !Array.isArray(memory)) return result;
  for (const scene of result.scenes) {
    if (!Array.isArray(scene.predictions)) continue;
    const vector = scoreVector(scene);
    let nearest = null;
    let nearestDistance = Infinity;
    for (const example of memory) {
      if (!validExample(example)) continue;
      const distance = Math.sqrt(CATEGORIES.reduce((sum, category) => {
        const delta = vector[category] - Number(example.vector[category]);
        return sum + delta * delta;
      }, 0));
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = example;
      }
    }
    if (nearest && nearestDistance <= MAX_DISTANCE) {
      scene.modelCategory = scene.modelCategory || scene.category;
      scene.category = nearest.category;
      scene.label = nearest.category;
      scene.learnedOverride = true;
      scene.score = Math.max(Number(scene.score) || 0, 0.25);
      scene.learningDistance = Number(nearestDistance.toFixed(4));
    }
  }
  return result;
}
