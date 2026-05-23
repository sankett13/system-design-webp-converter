const fs = require("fs");
const converter = require("./services/converter");
const cache = require("./services/cache");
const db = require("./services/db");
const { getQueue } = require("./services/queue");

const worker = getQueue().process(async (job) => {
  const { filePath, fileHash, originalName, originalSize, mimeType, clientIp } =
    job.data;

  job.progress(10);

  const output = await converter.toWebp(filePath, fileHash, originalSize, originalName);

  job.progress(60);

  await cache.set(fileHash, JSON.stringify(output)).catch(() => {});

  job.progress(80);

  db.query(
    `INSERT INTO conversions
      (original_name, original_hash, original_size, webp_size, format, compression_ratio, client_ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      originalName,
      fileHash,
      originalSize,
      output.size,
      mimeType,
      ((1 - output.size / originalSize) * 100).toFixed(2),
      clientIp,
    ],
  ).catch(() => {});

  job.progress(90);

  fs.unlinkSync(filePath);

  job.progress(100);

  return output;
});

console.log("Worker started — waiting for conversion jobs...");
