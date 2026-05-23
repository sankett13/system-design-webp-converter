const sharp = require("sharp");
const path = require("path");
const fs = require("fs");

const OUTPUT_DIR = process.env.OUTPUT_DIR || "./app/output";

if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

async function toWebp(inputPath, hash, originalSize, originalName) {
  const outputPath = path.join(OUTPUT_DIR, `${hash}.webp`);

  const metadata = await sharp(inputPath).metadata();

  await sharp(inputPath).webp({ quality: 80 }).toFile(outputPath);

  const stats = fs.statSync(outputPath);

  return {
    webp_url: `/output/${hash}.webp`,
    webp_path: outputPath,
    original_format: metadata.format,
    original_name: originalName || "unknown",
    original_size: originalSize,
    width: metadata.width,
    height: metadata.height,
    size: stats.size,
    hash,
  };
}

module.exports = { toWebp };
