CREATE TABLE tsumitate_plans (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('債券', '投信', '株式', '金属', '暗号資産', 'その他')),
  name_pattern TEXT NOT NULL CHECK (length(trim(name_pattern)) > 0),
  cadence TEXT NOT NULL CHECK (length(trim(cadence)) > 0),
  expected_amount INTEGER CHECK (
    expected_amount IS NULL OR (typeof(expected_amount) = 'integer' AND expected_amount BETWEEN 1 AND 9007199254740991)
  ),
  start_month TEXT NOT NULL CHECK (start_month GLOB '[1-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(start_month, 6) BETWEEN '01' AND '12'),
  end_month TEXT CHECK (end_month GLOB '[1-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(end_month, 6) BETWEEN '01' AND '12' AND end_month >= start_month),
  status TEXT NOT NULL CHECK (status = 'active' OR (status = 'ended' AND end_month IS NOT NULL)),
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_tsumitate_plans_status_month ON tsumitate_plans(status, start_month DESC, id);

CREATE TABLE tsumitate_new (
  id TEXT PRIMARY KEY NOT NULL,
  month TEXT NOT NULL CHECK (month = substr(date, 1, 7)),
  date TEXT NOT NULL CHECK (date GLOB '[1-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date, '+0 days') IS date),
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (typeof(amount) = 'integer' AND amount BETWEEN 1 AND 9007199254740991),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  source TEXT NOT NULL,
  source_ref TEXT,
  detection TEXT NOT NULL CHECK (detection IN ('explicit', 'recurring_inferred', 'declared_plan')),
  status TEXT NOT NULL CHECK (
    (detection = 'explicit' AND status IN ('candidate', 'confirmed'))
    OR (detection = 'recurring_inferred' AND status = 'candidate')
    OR (detection = 'declared_plan' AND status = 'confirmed')
  ),
  note TEXT,
  dedupe_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO tsumitate_new (
  id, month, date, kind, name, amount, currency, source, source_ref, detection,
  status, note, dedupe_key, created_at, updated_at
)
SELECT id, month, date, kind, name, amount, currency, source, source_ref, detection,
  status, note, dedupe_key, created_at, updated_at
FROM tsumitate;

DROP TABLE tsumitate;
ALTER TABLE tsumitate_new RENAME TO tsumitate;
CREATE INDEX idx_tsumitate_date ON tsumitate(date, id);
