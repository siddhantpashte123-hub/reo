'use strict';
/**
 * Model-id hygiene.
 * Providers are inconsistent: Gemini returns "models/gemini-flash-latest" from
 * /models but rejects that prefix in chat payloads, and it lists ids that can
 * never be used for chat (image, tts, embeddings).
 */

const NON_CHAT = /(embedding|embed|aqa|tts|image|imagen|veo|whisper|audio)/i;

/** "models/gemini-2.5-flash" -> "gemini-2.5-flash" */
function normalizeModelId(id) {
  return String(id || '').replace(/^models\//, '').trim();
}

/** Can this id plausibly answer a chat completion? */
function isChatModel(id) {
  return !!id && !NON_CHAT.test(String(id));
}

/** Dedupe + normalize + drop non-chat ids (falls back to raw list if empty). */
function toChatModels(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const id = normalizeModelId(raw);
    if (!id || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    out.push(id);
  }
  const chat = out.filter(isChatModel);
  return chat.length ? chat : out;
}

module.exports = { normalizeModelId, isChatModel, toChatModels, NON_CHAT };
