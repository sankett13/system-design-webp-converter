const Queue = require("bull");

const conversionQueue = new Queue("image-conversion", {
  redis: {
    host: process.env.REDIS_HOST || "localhost",
    port: process.env.REDIS_PORT || 6379,
  },
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 2000 },
    removeOnComplete: 100,
    removeOnFail: 50,
  },
});

conversionQueue.on("error", (err) => {
  console.error("Bull queue error:", err);
});

conversionQueue.on("failed", (job, err) => {
  console.error(`Job ${job.id} failed:`, err.message);
});

conversionQueue.on("completed", (job) => {
  console.log(`Job ${job.id} completed`);
});

async function enqueue(filePath, fileHash, metadata) {
  const job = await conversionQueue.add({
    filePath,
    fileHash,
    originalName: metadata.originalName,
    originalSize: metadata.originalSize,
    mimeType: metadata.mimeType,
    clientIp: metadata.clientIp,
  });
  return job;
}

function getQueue() {
  return conversionQueue;
}

module.exports = { enqueue, getQueue };
