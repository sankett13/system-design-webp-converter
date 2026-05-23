const Redis = require("ioredis");

const redis = new Redis({
  host: process.env.REDIS_HOST || "localhost",
  port: process.env.REDIS_PORT || 6379,
  retryStrategy: (times) => (times > 3 ? null : Math.min(times * 100, 2000)),
  lazyConnect: true,
});

redis.connect().catch(() => {});

const WINDOW = 60;
const MAX_REQUESTS = 10;

async function rateLimit(req, res, next) {
  const ip = req.ip;
  const key = `rate:${ip}`;

  try {
    const current = await redis.incr(key);
    if (current === 1) {
      await redis.expire(key, WINDOW);
    }
    if (current > MAX_REQUESTS) {
      return res.status(429).json({
        error: "Too many requests. Try again in 60 seconds.",
        retry_after: WINDOW,
      });
    }
    next();
  } catch (err) {
    next();
  }
}

module.exports = rateLimit;
