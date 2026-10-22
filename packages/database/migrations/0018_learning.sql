ALTER TABLE content_items DROP CONSTRAINT content_items_kind_check;
ALTER TABLE content_items ADD CONSTRAINT content_items_kind_check
  CHECK (kind IN ('book', 'animal', 'place', 'card', 'lesson'));
ALTER TABLE joyhouse_oauth_attempts ADD COLUMN IF NOT EXISTS return_path text NOT NULL DEFAULT '/island';
CREATE TABLE IF NOT EXISTS learning_sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  lesson_id text NOT NULL,
  lesson_version integer NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  completed_steps jsonb NOT NULL DEFAULT '[]',
  responses jsonb NOT NULL DEFAULT '{}',
  return_context jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (user_id, lesson_id),
  FOREIGN KEY (lesson_id, lesson_version) REFERENCES content_versions(item_id, version)
);
CREATE INDEX IF NOT EXISTS learning_sessions_user_updated ON learning_sessions(user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS learning_awards (
  session_id uuid PRIMARY KEY REFERENCES learning_sessions(id),
  badge text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO content_items(id,kind,status,latest_version,definition) VALUES('cat-shape-lab','lesson','published',1,'{"id": "cat-shape-lab", "title": "小猫造型实验室", "description": "小狐狸邀请你用圆、三角形和椭圆认识小猫，再创作自己的小猫。这是原课程的形状探索篇，可以和家长一起完成。", "minutes": 10, "trigger": "library", "prerequisite": null, "steps": [{"id": "observe", "kind": "reading", "title": "先观察，再拆开", "text": "看看小猫的头、耳朵、身体和尾巴。我们的模型用了 3 个圆、2 个三角形和 3 个椭圆。眼睛、鼻子和胡须是细节，这次不计入主要部件。图形只是一种简化，你也可以有不同的拆法。"}, {"id": "count", "kind": "choice", "title": "数一数主要部件", "text": "只数这次模型的主要部件：3 个圆 + 2 个三角形 + 3 个椭圆，一共有多少个？", "options": ["6 个", "7 个", "8 个"], "correctIndex": 2}, {"id": "create", "kind": "cat-shapes", "title": "创作你的小猫", "text": "改变头的宽度，给小猫选一种颜色。先猜一猜，再观察变化；说说你保留了哪些特征。配色没有唯一正确答案。"}]}'::jsonb) ON CONFLICT DO NOTHING;
INSERT INTO content_versions(item_id,version,definition) SELECT id,1,definition FROM content_items WHERE id='cat-shape-lab' AND kind='lesson' ON CONFLICT DO NOTHING;
