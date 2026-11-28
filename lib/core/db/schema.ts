export const BASE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key TEXT,
  supported_protocols TEXT DEFAULT '["chat_completions"]',
  enabled INTEGER DEFAULT 1,
  weight INTEGER DEFAULT 1,
  max_concurrency INTEGER DEFAULT 64,
  timeout INTEGER DEFAULT 60,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME,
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
  id INTEGER PRIMARY KEY,
  alias TEXT NOT NULL,
  real_model TEXT NOT NULL,
  channel_id INTEGER NOT NULL,
  upstream_protocol TEXT DEFAULT 'chat_completions',
  is_public INTEGER DEFAULT 1,
  enabled INTEGER DEFAULT 1,
  weight INTEGER DEFAULT 1,
  copilot_compatibility INTEGER DEFAULT 0,
  supports_vision INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME,
  expires_at DATETIME DEFAULT NULL,
  system_prompt TEXT DEFAULT NULL,
  period_cycles TEXT DEFAULT NULL,
  multiplier_schedules TEXT DEFAULT NULL,
  retry_status_codes TEXT DEFAULT NULL,
  FOREIGN KEY (channel_id) REFERENCES channels(id)
);

CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  qps INTEGER DEFAULT -1,
  rpm INTEGER DEFAULT -1,
  tpm INTEGER DEFAULT -1,
  quota_requests INTEGER,
  quota_tokens INTEGER,
  period_cycles TEXT DEFAULT NULL,
  allowed_model_aliases TEXT DEFAULT '[]',
  auto_whitelist_models INTEGER DEFAULT 0,
  is_default INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL CHECK(length(username) >= 3 AND username NOT GLOB '*[^A-Za-z0-9]*'),
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin', 'user')),
  group_id INTEGER,
  rpm INTEGER DEFAULT -1,
  qps INTEGER DEFAULT -1,
  tpm INTEGER DEFAULT -1,
  quota_tokens INTEGER,
  quota_requests INTEGER,
  used_tokens INTEGER DEFAULT 0,
  used_requests INTEGER DEFAULT 0,
  period_cycles TEXT DEFAULT NULL,
  group_period_cycles TEXT DEFAULT NULL,
  inherit_group_periods INTEGER DEFAULT 1,
  allowed_model_aliases TEXT DEFAULT '[]',
  note TEXT,
  enabled INTEGER DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME,
  FOREIGN KEY (group_id) REFERENCES groups(id)
);

CREATE TABLE IF NOT EXISTS keys (
  id INTEGER PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL,
  used_tokens INTEGER DEFAULT 0,
  used_requests INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  last_used_at DATETIME,
  deleted_at DATETIME,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  key_id INTEGER NOT NULL,
  channel_id INTEGER,
  model_alias TEXT,
  real_model TEXT,
  stream INTEGER DEFAULT 0,
  status_code INTEGER,
  estimated_tokens INTEGER,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  latency_ms INTEGER,
  first_token_latency_ms INTEGER,
  output_tps REAL,
  route_attempts INTEGER DEFAULT 1,
  attempted_channels TEXT,
  skipped_channels TEXT,
  error_message TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_keys_key ON keys(key);
CREATE INDEX IF NOT EXISTS idx_models_alias_enabled ON models(alias, enabled);
CREATE INDEX IF NOT EXISTS idx_models_channel_id ON models(channel_id);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_logs_created_at ON logs(created_at);
CREATE INDEX IF NOT EXISTS idx_logs_user_id ON logs(user_id);
CREATE INDEX IF NOT EXISTS idx_logs_user_created_at ON logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_logs_user_id_id ON logs(user_id, id);
CREATE INDEX IF NOT EXISTS idx_logs_channel_created_at ON logs(channel_id, created_at);
CREATE INDEX IF NOT EXISTS idx_logs_key_id ON logs(key_id);

CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  pinned INTEGER DEFAULT 0,
  public_visible INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_announcements_pinned_created ON announcements(pinned, created_at);

CREATE TABLE IF NOT EXISTS stats (
  id INTEGER PRIMARY KEY,
  total_requests INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  failed_requests INTEGER NOT NULL DEFAULT 0,
  rate_limited_requests INTEGER NOT NULL DEFAULT 0,
  retry_requests INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS email_senders (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 25,
  secure INTEGER DEFAULT 0,
  auth_user TEXT DEFAULT '',
  auth_pass TEXT DEFAULT '',
  from_address TEXT NOT NULL,
  from_name TEXT DEFAULT '',
  daily_limit INTEGER DEFAULT 0,
  priority INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  sent_today INTEGER DEFAULT 0,
  sent_date TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_email_senders_enabled ON email_senders(enabled);

CREATE TABLE IF NOT EXISTS email_send_log (
  id INTEGER PRIMARY KEY,
  announcement_id INTEGER NOT NULL,
  recipient_email TEXT NOT NULL,
  sender_id INTEGER,
  status TEXT NOT NULL,
  error TEXT DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'announcement',
  title TEXT,
  content TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_email_send_log_announcement ON email_send_log(announcement_id);
CREATE INDEX IF NOT EXISTS idx_email_send_log_status ON email_send_log(status);

CREATE TABLE IF NOT EXISTS redeem_codes (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  batch_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'quota',
  token_quota INTEGER,
  request_quota INTEGER,
  period_cycles TEXT DEFAULT NULL,
  allowed_channel_ids TEXT DEFAULT '[]',
  allowed_model_aliases TEXT DEFAULT '[]',
  allowed_group_ids TEXT DEFAULT '[]',
  expires_at DATETIME DEFAULT NULL,
  enabled INTEGER DEFAULT 1,
  max_uses INTEGER DEFAULT 1,
  used_count INTEGER DEFAULT 0,
  note TEXT,
  created_by INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_redeem_codes_batch ON redeem_codes(batch_id);

CREATE TABLE IF NOT EXISTS redeem_balances (
  id INTEGER PRIMARY KEY,
  code_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  token_quota INTEGER,
  request_quota INTEGER,
  used_tokens INTEGER DEFAULT 0,
  used_requests INTEGER DEFAULT 0,
  period_cycles TEXT DEFAULT NULL,
  allowed_channel_ids TEXT DEFAULT '[]',
  allowed_model_aliases TEXT DEFAULT '[]',
  expires_at DATETIME DEFAULT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(code_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_redeem_balances_user ON redeem_balances(user_id);

CREATE TABLE IF NOT EXISTS redeem_redemptions (
  id INTEGER PRIMARY KEY,
  code_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  redeemed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(code_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_redeem_redemptions_user ON redeem_redemptions(user_id);

CREATE TABLE IF NOT EXISTS dsh_enrollments (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  key_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  client_id TEXT,
  callback_url TEXT,
  status TEXT DEFAULT 'pending',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  redeemed_at DATETIME,
  FOREIGN KEY (key_id) REFERENCES keys(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_dsh_enrollments_code ON dsh_enrollments(code);
CREATE INDEX IF NOT EXISTS idx_dsh_enrollments_user ON dsh_enrollments(user_id);
`;

export const POST_MIGRATION_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_models_alias_enabled_deleted ON models(alias, enabled, deleted_at, channel_id);
CREATE INDEX IF NOT EXISTS idx_channels_enabled_deleted ON channels(enabled, deleted_at);
CREATE INDEX IF NOT EXISTS idx_logs_created_model ON logs(created_at, model_alias) WHERE model_alias IS NOT NULL;
`;

export const DISABLE_MODELS_FOR_DISABLED_CHANNELS_SQL = `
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
