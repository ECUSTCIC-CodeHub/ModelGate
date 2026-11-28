export const MYSQL_BASE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS channels (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  base_url TEXT NOT NULL,
  api_key TEXT,
  supported_protocols TEXT DEFAULT NULL,
  enabled TINYINT(1) DEFAULT 1,
  weight INT DEFAULT 1,
  max_concurrency INT DEFAULT 64,
  timeout INT DEFAULT 60,
  user_agent TEXT,
  proxy_url TEXT,
  quota_tokens BIGINT,
  quota_requests BIGINT,
  quota_period INT,
  period_quota_tokens BIGINT,
  period_quota_requests BIGINT,
  period_used_tokens BIGINT DEFAULT 0,
  period_used_requests BIGINT DEFAULT 0,
  period_reset_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME,
  force_include_usage TINYINT(1) DEFAULT 1,
  expires_at DATETIME DEFAULT NULL,
  time_restrictions TEXT DEFAULT NULL,
  custom_headers TEXT DEFAULT NULL,
  request_body_omit TEXT DEFAULT NULL,
  period_cycles TEXT DEFAULT NULL,
  group_name TEXT DEFAULT NULL,
  retry_status_codes TEXT DEFAULT NULL,
  header_mappings TEXT DEFAULT NULL,
  multiplier_schedules TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS models (
  id INT AUTO_INCREMENT PRIMARY KEY,
  alias VARCHAR(255) NOT NULL,
  real_model VARCHAR(255) NOT NULL,
  channel_id INT NOT NULL,
  upstream_protocol VARCHAR(64) DEFAULT 'chat_completions',
  supported_protocols TEXT,
  is_public TINYINT(1) DEFAULT 1,
  enabled TINYINT(1) DEFAULT 1,
  weight INT DEFAULT 1,
  token_multiplier DOUBLE DEFAULT 1,
  request_multiplier DOUBLE DEFAULT 1,
  max_concurrency INT DEFAULT 0,
  copilot_compatibility TINYINT(1) DEFAULT 0,
  supports_vision TINYINT(1) DEFAULT 0,
  quota_mode VARCHAR(32) DEFAULT 'follow_group',
  quota_tokens BIGINT,
  quota_requests BIGINT,
  quota_period INT,
  period_quota_tokens BIGINT,
  period_quota_requests BIGINT,
  period_used_tokens BIGINT DEFAULT 0,
  period_used_requests BIGINT DEFAULT 0,
  period_reset_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME,
  expires_at DATETIME DEFAULT NULL,
  system_prompt TEXT DEFAULT NULL,
  period_cycles TEXT DEFAULT NULL,
  multiplier_schedules TEXT DEFAULT NULL,
  retry_status_codes TEXT DEFAULT NULL,
  FOREIGN KEY (channel_id) REFERENCES channels(id)
);

CREATE TABLE IF NOT EXISTS \`groups\` (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) UNIQUE NOT NULL,
  description TEXT,
  qps INT DEFAULT -1,
  rpm INT DEFAULT -1,
  tpm INT DEFAULT -1,
  quota_requests BIGINT,
  quota_tokens BIGINT,
  quota_period INT,
  period_quota_tokens BIGINT,
  period_quota_requests BIGINT,
  period_cycles TEXT DEFAULT NULL,
  allowed_model_aliases TEXT DEFAULT NULL,
  allowed_channel_ids TEXT DEFAULT NULL,
  auto_whitelist_models TINYINT(1) DEFAULT 0,
  oidc_claim_value TEXT,
  oidc_claim_expr TEXT,
  oidc_claim_priority INT DEFAULT 0,
  is_default TINYINT(1) DEFAULT 0,
  enabled TINYINT(1) DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME
);

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(255) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(16) NOT NULL CHECK(role IN ('admin', 'user')),
  group_id INT,
  oidc_issuer TEXT,
  oidc_subject TEXT,
  email TEXT,
  rpm INT DEFAULT -1,
  qps INT DEFAULT -1,
  tpm INT DEFAULT -1,
  quota_tokens BIGINT,
  quota_requests BIGINT,
  quota_period INT,
  period_quota_tokens BIGINT,
  period_quota_requests BIGINT,
  period_used_tokens BIGINT DEFAULT 0,
  period_used_requests BIGINT DEFAULT 0,
  period_reset_at DATETIME,
  used_tokens DOUBLE DEFAULT 0,
  used_requests DOUBLE DEFAULT 0,
  period_cycles TEXT DEFAULT NULL,
  group_period_cycles TEXT DEFAULT NULL,
  inherit_group_periods TINYINT DEFAULT 1,
  allowed_model_aliases TEXT DEFAULT NULL,
  note TEXT,
  enabled TINYINT(1) DEFAULT 1,
  webhook_role VARCHAR(255) DEFAULT '',
  webhook_tags TEXT DEFAULT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME,
  FOREIGN KEY (group_id) REFERENCES \`groups\`(id)
);

CREATE TABLE IF NOT EXISTS \`keys\` (
  id INT AUTO_INCREMENT PRIMARY KEY,
  \`key\` VARCHAR(255) UNIQUE NOT NULL,
  name VARCHAR(255) DEFAULT '',
  user_id INT NOT NULL,
  used_tokens DOUBLE DEFAULT 0,
  used_requests DOUBLE DEFAULT 0,
  enabled TINYINT(1) DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  last_used_at DATETIME,
  deleted_at DATETIME,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS settings (
  \`key\` VARCHAR(255) PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  key_id INT NOT NULL,
  channel_id INT,
  model_alias VARCHAR(255),
  real_model VARCHAR(255),
  stream TINYINT(1) DEFAULT 0,
  status_code INT,
  estimated_tokens INT,
  prompt_tokens INT,
  completion_tokens INT,
  total_tokens INT,
  token_source VARCHAR(64),
  metadata TEXT,
  latency_ms INT,
  first_token_latency_ms INT,
  output_tps DOUBLE,
  route_attempts INT DEFAULT 1,
  attempted_channels TEXT,
  skipped_channels TEXT,
  error_message LONGTEXT,
  client_ip VARCHAR(64),
  user_agent TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS announcements (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  content TEXT NOT NULL,
  pinned TINYINT(1) DEFAULT 0,
  public_visible TINYINT(1) DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS stats (
  id INT PRIMARY KEY,
  total_requests BIGINT NOT NULL DEFAULT 0,
  total_tokens BIGINT NOT NULL DEFAULT 0,
  failed_requests BIGINT NOT NULL DEFAULT 0,
  rate_limited_requests BIGINT NOT NULL DEFAULT 0,
  retry_requests BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS email_senders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  host VARCHAR(255) NOT NULL,
  port INT NOT NULL DEFAULT 25,
  secure TINYINT(1) DEFAULT 0,
  auth_user TEXT DEFAULT NULL,
  auth_pass TEXT DEFAULT NULL,
  from_address VARCHAR(255) NOT NULL,
  from_name VARCHAR(255) DEFAULT '',
  daily_limit INT DEFAULT 0,
  priority INT DEFAULT 0,
  enabled TINYINT(1) DEFAULT 1,
  sent_today INT DEFAULT 0,
  sent_date VARCHAR(10) DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS email_send_log (
  id INT AUTO_INCREMENT PRIMARY KEY,
  announcement_id INT NOT NULL,
  recipient_email VARCHAR(255) NOT NULL,
  sender_id INT,
  status VARCHAR(16) NOT NULL,
  error TEXT DEFAULT NULL,
  kind VARCHAR(16) NOT NULL DEFAULT 'announcement',
  title TEXT,
  content TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS redeem_codes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(255) UNIQUE NOT NULL,
  batch_id VARCHAR(64) NOT NULL,
  kind VARCHAR(16) NOT NULL DEFAULT 'quota',
  token_quota BIGINT,
  request_quota BIGINT,
  period_cycles TEXT DEFAULT NULL,
  allowed_channel_ids TEXT DEFAULT NULL,
  allowed_model_aliases TEXT DEFAULT NULL,
  allowed_group_ids TEXT DEFAULT NULL,
  expires_at DATETIME DEFAULT NULL,
  enabled TINYINT(1) DEFAULT 1,
  max_uses INT DEFAULT 1,
  used_count INT DEFAULT 0,
  note TEXT,
  created_by INT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS redeem_balances (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code_id INT NOT NULL,
  user_id INT NOT NULL,
  token_quota BIGINT,
  request_quota BIGINT,
  used_tokens DOUBLE DEFAULT 0,
  used_requests DOUBLE DEFAULT 0,
  period_cycles TEXT DEFAULT NULL,
  allowed_channel_ids TEXT DEFAULT NULL,
  allowed_model_aliases TEXT DEFAULT NULL,
  expires_at DATETIME DEFAULT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_redeem_balances_code_user (code_id, user_id)
);

CREATE TABLE IF NOT EXISTS redeem_redemptions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code_id INT NOT NULL,
  user_id INT NOT NULL,
  redeemed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_redeem_redemptions_code_user (code_id, user_id)
);

CREATE TABLE IF NOT EXISTS dsh_enrollments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(64) UNIQUE NOT NULL,
  key_id INT NOT NULL,
  user_id INT NOT NULL,
  client_id VARCHAR(255),
  callback_url TEXT,
  status VARCHAR(16) DEFAULT 'pending',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  redeemed_at DATETIME,
  FOREIGN KEY (key_id) REFERENCES \`keys\`(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
`;

export const MYSQL_BASE_INDEXES = [
  { name: "idx_models_alias_enabled", table: "models", expr: "(alias, enabled)" },
  { name: "idx_models_channel_id", table: "models", expr: "(channel_id)" },
  { name: "idx_users_username", table: "users", expr: "(username)" },
  { name: "idx_users_role", table: "users", expr: "(role)" },
  { name: "idx_logs_created_at", table: "logs", expr: "(created_at)" },
  { name: "idx_logs_user_id", table: "logs", expr: "(user_id)" },
  { name: "idx_logs_user_created_at", table: "logs", expr: "(user_id, created_at)" },
  { name: "idx_logs_user_id_id", table: "logs", expr: "(user_id, id)" },
  { name: "idx_logs_channel_created_at", table: "logs", expr: "(channel_id, created_at)" },
  { name: "idx_logs_key_id", table: "logs", expr: "(key_id)" },
  { name: "idx_keys_key", table: "`keys`", expr: "(`key`)" },
  { name: "idx_announcements_pinned_created", table: "announcements", expr: "(pinned, created_at)" },
  { name: "idx_email_senders_enabled", table: "email_senders", expr: "(enabled)" },
  { name: "idx_email_send_log_announcement", table: "email_send_log", expr: "(announcement_id)" },
  { name: "idx_email_send_log_status", table: "email_send_log", expr: "(status)" },
  { name: "idx_redeem_codes_batch", table: "redeem_codes", expr: "(batch_id)" },
  { name: "idx_redeem_balances_user", table: "redeem_balances", expr: "(user_id)" },
  { name: "idx_redeem_redemptions_user", table: "redeem_redemptions", expr: "(user_id)" },
  { name: "idx_dsh_enrollments_code", table: "dsh_enrollments", expr: "(code)" },
  { name: "idx_dsh_enrollments_user", table: "dsh_enrollments", expr: "(user_id)" },
] as const;

export const MYSQL_POST_MIGRATION_INDEXES = [
  { name: "idx_models_alias_enabled_deleted", table: "models", expr: "(alias, enabled, deleted_at, channel_id)" },
  { name: "idx_channels_enabled_deleted", table: "channels", expr: "(enabled, deleted_at)" },
  { name: "idx_logs_created_model", table: "logs", expr: "(created_at, model_alias)" },
] as const;

export const MYSQL_DISABLE_MODELS_FOR_DISABLED_CHANNELS_SQL = `
  UPDATE models
  SET enabled = 0
  WHERE enabled = 1
    AND deleted_at IS NULL
    AND channel_id IN (
      SELECT id
      FROM channels
      WHERE enabled = 0 OR deleted_at IS NOT NULL
    )
`;
