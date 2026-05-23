const Redis = require("ioredis");

const redis = new Redis({
  host: process.env.REDIS_HOST || "localhost",
  port: process.env.REDIS_PORT || 6379,
  retryStrategy: (times) => (times > 3 ? null : Math.min(times * 100, 2000)),
  lazyConnect: true,
});

redis.connect().catch(() => {});

const CACHE_TTL = 3600;

async function get(key) {
  try {
    return await redis.get(`webp:${key}`);
  } catch (err) {
    console.error("Redis get error:", err);
    return null;
  }
}

async function set(key, value) {
  try {
    await redis.setex(`webp:${key}`, CACHE_TTL, value);
  } catch (err) {
    console.error("Redis set error:", err);
  }
}

module.exports = { get, set };
