-- Study: the small learning questions an island animal asks the child who
-- pats it. Themes (千字文 · 接一接, 乘法 · 容易…) hold their questions as a
-- draft in the admin console; publishing freezes a numbered version. The
-- island reads published versions only, so a half-edited draft is never
-- asked, and a retired theme asks nothing.
CREATE TABLE study_themes (
  id text PRIMARY KEY,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'retired')),
  latest_version integer NOT NULL DEFAULT 0,
  -- The theme's own fields and its draft questions, with their answers.
  draft jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Published snapshots are immutable.
CREATE TABLE study_versions (
  theme_id text NOT NULL REFERENCES study_themes(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  definition jsonb NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (theme_id, version)
);

-- Every question the server handed out, with the question as asked and what
-- came back. (theme_id is not a foreign key on purpose: a theme may be
-- deleted while its questions are still on record here, each whole in
-- itself.) The question carries its answer, and lives only here: the
-- browser is sent the question without its answer, and cannot tell the
-- journal that it answered right.
--
-- The whole question is kept rather than a pointer into a theme version, so
-- the animal's remark after an answer is made from the very question that
-- was asked, even if the theme was republished in between.
CREATE TABLE study_offers (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  theme_id text NOT NULL,
  -- The animal that asked, by the id the game knows it by, and its species.
  animal_id text NOT NULL,
  species text NOT NULL,
  item jsonb NOT NULL CHECK (jsonb_typeof(item) = 'object'),
  -- The options in the order the browser was given them.
  options jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  -- What the player chose, exactly as it was shown — or JSON null when the
  -- choice was not one of the options offered (which is a wrong answer).
  -- SQL NULL only while the question is unanswered.
  chosen jsonb,
  correct boolean,
  -- Growth tasks this answer completed, for the record.
  completed jsonb,
  -- A row is answered, with a verdict and a recorded choice, or not at all.
  CHECK (
    (answered_at IS NULL AND correct IS NULL AND chosen IS NULL)
    OR (answered_at IS NOT NULL AND correct IS NOT NULL AND chosen IS NOT NULL)
  )
);
-- An open offer is looked up by its owner; answered ones by recency.
CREATE INDEX study_offers_user_recent
  ON study_offers(user_id, created_at DESC);
CREATE INDEX study_offers_open
  ON study_offers(user_id)
  WHERE answered_at IS NULL;

-- Each attempt by the model to write questions for a theme: the request and
-- the raw reply, what was taken and why the rest was refused. Kept for
-- review in the admin console; a refused question never reaches a draft.
CREATE TABLE study_generations (
  id uuid PRIMARY KEY,
  theme_id text NOT NULL,
  brief text NOT NULL,
  accepted integer NOT NULL DEFAULT 0 CHECK (accepted >= 0),
  refused integer NOT NULL DEFAULT 0 CHECK (refused >= 0),
  -- One entry per refused question: where it was in the reply, and why.
  refusals jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(refusals) = 'array'),
  -- Off the record when the reply could not be read at all, else the reply.
  raw_output text,
  error text,
  model text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX study_generations_theme
  ON study_generations(theme_id, created_at DESC);
