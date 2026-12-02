import { ApiError } from "./errors.js";

/**
 * Independent feature switches for the interaction-model phases. Each ships
 * dark and can be rolled back alone: cards (knowledge cards), speaking
 * entities (deep chat for built-in residents and devices), ecology (the
 * bounded animal-population simulation), society (residents gathering to
 * discuss a topic, with a live feed), birds (catching the two wild birds
 * with balls the server hands out), study (the learning questions an animal
 * asks the child who pats it).
 */
export function featuresEnabled() {
  return {
    adaptiveLearning: process.env.ADAPTIVE_LEARNING_ENABLED === "true",
    learning: process.env.LEARNING_ENABLED === "true",
    cards: process.env.KNOWLEDGE_CARDS_ENABLED === "true",
    speakingEntities: process.env.SPEAKING_ENTITIES_ENABLED === "true",
    ecology: process.env.ECOLOGY_ENABLED === "true",
    society: process.env.SOCIETY_ENABLED === "true",
    birds: process.env.BIRDS_ENABLED === "true",
    study: process.env.STUDY_ENABLED === "true",
  };
}
export type FeatureFlags = ReturnType<typeof featuresEnabled>;
export type FeatureKey = keyof FeatureFlags;

export function requireFeature(key: FeatureKey) {
  if (!featuresEnabled()[key])
    throw new ApiError(403, "FEATURE_DISABLED", "这个功能暂时没有开放。");
}
