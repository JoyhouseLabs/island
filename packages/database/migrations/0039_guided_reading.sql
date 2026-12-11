CREATE TABLE guided_positions (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  book_id text NOT NULL REFERENCES content_items ON DELETE CASCADE,
  passage_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  PRIMARY KEY (user_id, book_id)
);
CREATE TABLE guided_notes (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  id uuid NOT NULL,
  book_id text NOT NULL REFERENCES content_items ON DELETE CASCADE,
  version integer NOT NULL,
  passage_id text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX guided_notes_book ON guided_notes(user_id, book_id, created_at DESC);
CREATE TABLE guided_devices (
  token_hash text PRIMARY KEY,
  code_hash text UNIQUE,
  excerpt text,
  excerpt_version integer,
  excerpt_passage text,
  excerpt_until timestamptz,
  expires_at timestamptz NOT NULL,
  session_hash text REFERENCES sessions(token_hash) ON DELETE CASCADE,
  book_id text REFERENCES content_items ON DELETE CASCADE
);
CREATE INDEX guided_devices_expiry ON guided_devices(expires_at);
-- Only editorial text is seeded. Editors publish the example from the normal book console.
INSERT INTO content_items(id, kind, status, latest_version, definition)
VALUES ('naval-reading', 'book', 'draft', 0, $book$
{
  "id":"naval-reading","title":"纳瓦尔宝典 · 精读","author":"埃里克·乔根森 著 · 赵灿 译",
  "note":"Island 原创伴读，配合中信版原书。","sharedOnShelf":true,
  "chapters":[{"id":"specific-knowledge","title":"找到天赋所在，积累专长","lines":["翻到第一章的专长一节。边读边记一件你愿意反复练习的小事。"]}],
  "passages":[
    {"id":"notice-ease","title":"留意一件顺手的事","source":"第一章 · 找到天赋所在，积累专长","page":40,"guide":"先读开头的销售例子。留意作者用了哪些可以观察到的行为，来描述一个人擅长什么。","question":"过去一年，有哪件别人觉得难、你却愿意反复做的事？"},
    {"id":"outside-view","title":"听见别人的观察","source":"第一章 · 找到天赋所在，积累专长","page":43,"guide":"读到母亲谈起职业选择的地方。把当事人对自己的描述和旁观者看到的细节并排想一想。","question":"朋友最常因为什么事来请你帮忙？举一个具体场景。"},
    {"id":"practice-week","title":"给好奇心一次练习","source":"第一章 · 找到天赋所在，积累专长","page":45,"guide":"读到本节的结尾，回看前两次记录。把一个想深入的问题缩到本周可以动手试一次。","question":"你会做什么小实验？出现什么结果时，你愿意再试一次？"}
  ]
}
$book$::jsonb) ON CONFLICT (id) DO NOTHING;
