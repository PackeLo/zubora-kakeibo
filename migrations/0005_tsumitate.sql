CREATE TABLE tsumitate (
  id TEXT PRIMARY KEY NOT NULL,
  month TEXT NOT NULL CHECK (month = substr(date, 1, 7)),
  date TEXT NOT NULL CHECK (date GLOB '[1-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date, '+0 days') IS date),
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (typeof(amount) = 'integer' AND amount BETWEEN 1 AND 9007199254740991),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  source TEXT NOT NULL,
  source_ref TEXT,
  detection TEXT NOT NULL CHECK (detection IN ('explicit', 'recurring_inferred')),
  status TEXT NOT NULL CHECK (status = 'candidate' OR (status = 'confirmed' AND detection = 'explicit')),
  note TEXT,
  dedupe_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_tsumitate_date ON tsumitate(date, id);
