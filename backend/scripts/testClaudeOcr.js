// Runs business-card photos through the Claude OCR path (no HTTP server, no database)
// and prints the cards the API would return.
//
// Usage: ANTHROPIC_API_KEY=... node scripts/testClaudeOcr.js <imagesDir> [bulk|single]
//   bulk   - one card per photo (default)
//   single - first photo is the front, second (optional) is the back of one card
require("dotenv").config();

// The legacy Vision/OpenAI clients are created when the controller loads; they're unused here.
process.env.GOOGLE_CLOUD_CREDENTIALS ||= "{}";
process.env.OPENAI_API_KEY ||= "unused";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { readCardsWithClaude, validateAndScoreCard } = require("../controllers/ocrController");

(async () => {
  const dir = process.argv[2];
  const mode = process.argv[3] || "bulk";
  if (!dir) {
    console.error("Usage: node scripts/testClaudeOcr.js <imagesDir> [bulk|single]");
    process.exit(1);
  }

  const images = fs.readdirSync(dir).filter((f) => /\.(jpe?g|png|gif|bmp|webp)$/i.test(f)).sort();
  if (images.length === 0) {
    console.error(`No .jpg/.png/.gif/.bmp/.webp images in ${dir}`);
    process.exit(1);
  }

  // The controller deletes uploads after reading them (they're multer temp files), so use copies
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-ocr-"));
  const files = images.map((f) => {
    const copy = path.join(tmp, f);
    fs.copyFileSync(path.join(dir, f), copy);
    return { path: copy, originalname: f };
  });
  const req = mode === "single"
    ? { files: { frontImage: [files[0]], backImage: files[1] ? [files[1]] : [] } }
    : { files: { files } };

  const started = Date.now();
  let result;
  try {
    result = await readCardsWithClaude(req, mode);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (result.error) {
    console.error(`Error ${result.status}: ${result.error}`);
    process.exit(1);
  }

  const cards = result.cards.map(validateAndScoreCard);
  console.log(`\n${images.length} photo(s) -> ${result.processed} read -> ${cards.length} card(s) after merging duplicates, in ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
  for (const c of cards) {
    console.log(
      `${c.isValid ? "✅" : "❌"} ${String(c.confidence).padStart(3)} | ${(c.fullName || "-").padEnd(24)} | ` +
      `${(c.company || "-").slice(0, 28).padEnd(28)} | ${c.jobTitle || "-"}`
    );
    console.log(`        phones: ${c.phones.join(", ") || "-"} | emails: ${c.emails.join(", ") || "-"}`);
    console.log(`        web: ${c.websites.join(", ") || "-"} | address: ${c.address || "-"}`);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
