CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  icon TEXT NOT NULL,
  color TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 1,
  is_admin INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);

-- Only a hash of each login token is stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE food_items (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('mad', 'drikke')),
  title TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 16),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE food_claims (
  item_id INTEGER NOT NULL REFERENCES food_items(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id, user_id)
);

CREATE TABLE games (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT ''
);

CREATE TABLE date_options (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  time TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (day, time)
);
CREATE TABLE date_votes (
  option_id INTEGER NOT NULL REFERENCES date_options(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer TEXT NOT NULL CHECK (answer IN ('ja', 'maaske', 'nej')),
  PRIMARY KEY (option_id, user_id)
);

-- One row: the party itself.
CREATE TABLE party (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  locked_option_id INTEGER REFERENCES date_options(id) ON DELETE SET NULL,
  host_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  address TEXT NOT NULL DEFAULT '',
  info TEXT NOT NULL DEFAULT ''
);
INSERT INTO party (id) VALUES (1);

CREATE TABLE needs (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 200)
);
CREATE TABLE need_pledges (
  need_id INTEGER NOT NULL REFERENCES needs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  PRIMARY KEY (need_id, user_id)
);
