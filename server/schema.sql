CREATE TABLE IF NOT EXISTS users (
  id BIGINT PRIMARY KEY,               -- Telegram user id
  first_name TEXT NOT NULL, last_name TEXT, username TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS subjects (
  id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  created_by BIGINT REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS homework (
  id SERIAL PRIMARY KEY,
  subject_id INT NOT NULL REFERENCES subjects(id),
  due_date DATE NOT NULL,
  description TEXT NOT NULL,
  teacher TEXT, link TEXT,
  created_by BIGINT NOT NULL REFERENCES users(id),
  updated_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS homework_due_idx ON homework(due_date);
-- Файлы: храним Telegram file_id (бот сохраняет фото в чат), без своего хранилища
CREATE TABLE IF NOT EXISTS attachments (
  id SERIAL PRIMARY KEY,
  homework_id INT NOT NULL REFERENCES homework(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, file_id TEXT NOT NULL, name TEXT
);
-- Задел под будущее: личные отметки, история изменений
CREATE TABLE IF NOT EXISTS completions (
  user_id BIGINT REFERENCES users(id), homework_id INT REFERENCES homework(id) ON DELETE CASCADE,
  done_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (user_id, homework_id)
);
CREATE TABLE IF NOT EXISTS homework_history (
  id SERIAL PRIMARY KEY, homework_id INT, changed_by BIGINT,
  action TEXT, snapshot JSONB, at TIMESTAMPTZ NOT NULL DEFAULT now()
);
