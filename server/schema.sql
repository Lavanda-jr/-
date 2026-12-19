CREATE TABLE IF NOT EXISTS users (
  id BIGINT PRIMARY KEY,               -- Telegram user id
  first_name TEXT NOT NULL, last_name TEXT, username TEXT, display_name TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT;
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

-- Вложения домашних заданий: содержимое хранится в PostgreSQL, отдельно от временной файловой системы Render.
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS storage_data BYTEA;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS mime_type TEXT;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS size_bytes BIGINT;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS uploaded_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS attachments_homework_created ON attachments(homework_id, created_at, id);

-- Задел под будущее: личные отметки, история изменений
CREATE TABLE IF NOT EXISTS completions (
  user_id BIGINT REFERENCES users(id), homework_id INT REFERENCES homework(id) ON DELETE CASCADE,
  done_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (user_id, homework_id)
);
CREATE TABLE IF NOT EXISTS homework_history (
  id SERIAL PRIMARY KEY, homework_id INT, changed_by BIGINT,
  action TEXT, snapshot JSONB, at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ===== Несколько групп =====
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS groups (
  id SERIAL PRIMARY KEY, name TEXT NOT NULL, invite_code TEXT UNIQUE NOT NULL,
  created_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS memberships (
  group_id INT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','editor','member')),
  PRIMARY KEY (group_id, user_id)
);
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS group_id INT REFERENCES groups(id) ON DELETE CASCADE;
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE homework ADD COLUMN IF NOT EXISTS group_id INT REFERENCES groups(id) ON DELETE CASCADE;
ALTER TABLE homework ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT FALSE;
-- Preserve homework records when a manually added subject is removed.
ALTER TABLE homework ADD COLUMN IF NOT EXISTS subject_label TEXT;
UPDATE homework h SET subject_label=s.name
  FROM subjects s WHERE h.subject_id=s.id AND h.subject_label IS NULL;
ALTER TABLE homework ALTER COLUMN subject_id DROP NOT NULL;
ALTER TABLE homework DROP CONSTRAINT IF EXISTS homework_subject_id_fkey;
ALTER TABLE homework ADD CONSTRAINT homework_subject_id_fkey
  FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE SET NULL;
ALTER TABLE subjects DROP CONSTRAINT IF EXISTS subjects_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS subjects_group_name ON subjects(group_id, name);
CREATE INDEX IF NOT EXISTS homework_group_due ON homework(group_id, due_date);


-- Личный статус выполнения задания для каждого участника группы.
CREATE TABLE IF NOT EXISTS homework_progress (
  homework_id INT NOT NULL REFERENCES homework(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('in_progress', 'done')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (homework_id, user_id)
);

-- Уведомления внутри приложения для каждого участника группы.
CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  group_id INT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  homework_id INT REFERENCES homework(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('homework_created', 'homework_updated', 'homework_deleted')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS notifications_user_group_created ON notifications(user_id, group_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_unread ON notifications(user_id, group_id) WHERE read_at IS NULL;

-- Персональные напоминания: становятся видимыми после наступления scheduled_at.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ;
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (type IN ('homework_created', 'homework_updated', 'homework_deleted', 'custom_reminder', 'group_event'));
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS created_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS notifications_scheduled ON notifications(user_id, group_id, scheduled_at) WHERE type='custom_reminder';


-- Привязка внутренней группы приложения к учебной группе МИСИС.
ALTER TABLE groups ADD COLUMN IF NOT EXISTS schedule_institute TEXT;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS schedule_group TEXT;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS schedule_source TEXT;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS schedule_synced_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS schedule_lessons (
  id BIGSERIAL PRIMARY KEY,
  group_id INT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  weekday TEXT NOT NULL DEFAULT '',
  time_label TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  teacher TEXT NOT NULL DEFAULT '',
  room TEXT NOT NULL DEFAULT '',
  week_type TEXT NOT NULL DEFAULT 'both',
  lesson_type TEXT NOT NULL DEFAULT '',
  subgroup TEXT NOT NULL DEFAULT 'both',
  source_sheet TEXT NOT NULL DEFAULT '',
  source_row INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE schedule_lessons ADD COLUMN IF NOT EXISTS week_type TEXT NOT NULL DEFAULT 'both';
ALTER TABLE schedule_lessons ADD COLUMN IF NOT EXISTS lesson_type TEXT NOT NULL DEFAULT '';
ALTER TABLE schedule_lessons ADD COLUMN IF NOT EXISTS subgroup TEXT NOT NULL DEFAULT 'both';
CREATE INDEX IF NOT EXISTS schedule_lessons_group ON schedule_lessons(group_id, weekday, time_label);

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS broadcast_id UUID;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS notifications_broadcast ON notifications(broadcast_id) WHERE broadcast_id IS NOT NULL;


-- Общий кэш расписаний МИСИС: пользователи читают уже разобранные данные из БД.
CREATE TABLE IF NOT EXISTS schedule_catalog_institutes (
  institute_name TEXT PRIMARY KEY,
  source_url TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','error')),
  error TEXT,
  synced_at TIMESTAMPTZ,
  group_count INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS schedule_catalog_groups (
  institute_name TEXT NOT NULL REFERENCES schedule_catalog_institutes(institute_name) ON DELETE CASCADE,
  group_code TEXT NOT NULL,
  subjects JSONB NOT NULL DEFAULT '[]'::jsonb,
  lessons JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (institute_name, group_code)
);
CREATE INDEX IF NOT EXISTS schedule_catalog_group_search
  ON schedule_catalog_groups (institute_name, group_code);

-- События группы имеют отдельную дату/время и отображаются в календаре.
CREATE INDEX IF NOT EXISTS notifications_group_events_date
  ON notifications(group_id, scheduled_at)
  WHERE type='group_event';


-- Доставка общих напоминаний в личные чаты Telegram.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS telegram_sent_at TIMESTAMPTZ;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS telegram_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS telegram_last_error TEXT;
CREATE INDEX IF NOT EXISTS notifications_telegram_due
  ON notifications(scheduled_at, id)
  WHERE type='custom_reminder' AND broadcast_id IS NOT NULL AND telegram_sent_at IS NULL;
