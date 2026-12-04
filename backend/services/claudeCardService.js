// services/claudeCardService.js
// Reads business-card photos directly with Claude (vision + structured output),
// replacing the Google Vision OCR + GPT parsing steps.

const Anthropic = require("@anthropic-ai/sdk");
const sharp = require("sharp");
const llmLogger = require("../utils/llmLogger");

const MODEL = process.env.CLAUDE_OCR_MODEL || "claude-haiku-5-5";
const EFFORT = process.env.CLAUDE_OCR_EFFORT || "low";
const CONCURRENCY = Math.max(1, parseInt(process.env.CLAUDE_OCR_CONCURRENCY, 10) || 5);

// Photos are downscaled before upload: keeps every request under the API's
// per-image size limit and bounds the input tokens per card (~2k tokens).
const MAX_IMAGE_EDGE = 1568;

const CARD_SCHEMA = {
  type: "object",
  properties: {
    fullName: { type: "string" },
    jobTitle: { type: "string" },
    company: { type: "string" },
    phones: { type: "array", items: { type: "string" } },
    emails: { type: "array", items: { type: "string" } },
    websites: { type: "array", items: { type: "string" } },
    address: { type: "string" },
  },
  required: ["fullName", "jobTitle", "company", "phones", "emails", "websites", "address"],
  additionalProperties: false,
};

const PROMPT_ONE_SIDE =
  "Extract the contact details from this business card photo.";
const PROMPT_TWO_SIDES =
  "These photos are the front and back of the same business card. " +
  "Extract the contact details from both sides into a single record.";
const PROMPT_RULES =
  " fullName is the person's name only, never the company or a place; jobTitle is their designation. " +
  "company is the brand name the card presents; when the card also prints a legal entity, " +
  "manufacturer or parent company (e.g. \"... Pvt. Ltd.\", \"Marketed by ...\", \"A company of ...\"), prefer the brand. " +
  "Use an empty string or empty list for anything not printed on the card - do not guess. " +
  "Give phone numbers with country code when shown, emails and websites exactly as printed, " +
  "and the full postal address on one line. Ignore slogans and product lists.";

let client;
function getClient() {
  // Reads ANTHROPIC_API_KEY from the environment
  if (!client) client = new Anthropic();
  return client;
}

function isConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

async function toImageBlock(filePath) {
  const jpeg = await sharp(filePath)
    .rotate() // honour EXIF orientation from phone cameras
    .resize(MAX_IMAGE_EDGE, MAX_IMAGE_EDGE, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
  return {
    type: "image",
    source: { type: "base64", media_type: "image/jpeg", data: jpeg.toString("base64") },
  };
}

/**
 * Extract one card from one or two photos (front, optional back).
 * Returns the raw fields from CARD_SCHEMA; throws if the card can't be read.
 */
async function extractCard(imagePaths) {
  const startTime = Date.now();
  const fnName = "extractCard";
  const requestInfo = { model: MODEL, effort: EFFORT, images: imagePaths.length };

  try {
    const imageBlocks = await Promise.all(imagePaths.map(toImageBlock));
    const prompt = (imagePaths.length > 1 ? PROMPT_TWO_SIDES : PROMPT_ONE_SIDE) + PROMPT_RULES;

    const response = await getClient().messages.create({
      model: MODEL,
      max_tokens: 4000,
      output_config: { effort: EFFORT, format: { type: "json_schema", schema: CARD_SCHEMA } },
      messages: [{ role: "user", content: [...imageBlocks, { type: "text", text: prompt }] }],
    });

    if (response.stop_reason === "refusal") {
      throw new Error("Claude declined to read this image");
    }
    if (response.stop_reason === "max_tokens") {
      throw new Error("Claude response was cut off before the card was complete");
    }
    const textBlock = response.content.find((block) => block.type === "text");
    if (!textBlock) throw new Error("Claude returned no card data");
    const card = JSON.parse(textBlock.text);

    llmLogger.logResponse("claudeCardService", fnName, {
      ...requestInfo,
      usage: response.usage,
      parsedData: card,
    }, Date.now() - startTime);

    return card;
  } catch (err) {
    llmLogger.logError("claudeCardService", fnName, err, requestInfo);
    throw err;
  }
}

/**
 * Run fn over items with at most `limit` in flight; results keep input order.
 * A failed item yields null so one bad photo doesn't fail the whole upload.
 */
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length).fill(null);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index], index);
      } catch (err) {
        console.error(`Claude card extraction failed for item ${index + 1}:`, err.message);
        results[index] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Extract many cards, one per entry in `imageGroups` (each entry is an array of
 * file paths: [front] or [front, back]). Failed cards come back as null.
 */
function extractCards(imageGroups) {
  return mapWithConcurrency(imageGroups, CONCURRENCY, (paths) => extractCard(paths));
}

module.exports = { extractCard, extractCards, isConfigured, MODEL };
