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
CREATE INDEX IF NOT EXISTS idx_created_at ON conversions(created_at);
