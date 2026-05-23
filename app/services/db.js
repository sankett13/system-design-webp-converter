const { Pool } = require("pg");

const pool = new Pool({
  host: process.env.PGHOST || "localhost",
  port: process.env.PGPORT || 5432,
  user: process.env.PGUSER || "postgres",
  password: process.env.PGPASSWORD || "postgres",
  database: process.env.PGDATABASE || "webp_converter",
});

pool.on("error", () => {});

async function query(text, params) {
  const client = await pool.connect();
  try {
    const result = await client.query(text, params);
    return result;
  } finally {
    client.release();
  }
}

async function isConnected() {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

async function init() {
  const createTable = `
    CREATE TABLE IF NOT EXISTS conversions (
      id SERIAL PRIMARY KEY,
      original_name VARCHAR(255) NOT NULL,
      original_hash VARCHAR(64) NOT NULL UNIQUE,
      original_size INTEGER NOT NULL,
      webp_size INTEGER NOT NULL,
      format VARCHAR(50) NOT NULL,
      compression_ratio DECIMAL(5,2),
      client_ip VARCHAR(45),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_original_hash ON conversions(original_hash);
  `;
  try {
    await query(createTable);
    console.log("Database initialized");
  } catch (err) {
    console.error("Database init error:", err);
  }
}

init();

module.exports = { query, isConnected };
