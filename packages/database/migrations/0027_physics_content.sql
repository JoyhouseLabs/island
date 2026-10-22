CREATE TABLE physics_texts (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 100),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX physics_texts_owner ON physics_texts(user_id);
CREATE TABLE physics_text_versions (
  document_id uuid NOT NULL REFERENCES physics_texts(id),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 100),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  text text NOT NULL CHECK (char_length(text) <= 10000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id,version)
);
CREATE TABLE physics_text_saves (
  user_id uuid NOT NULL REFERENCES users(id),
  key uuid NOT NULL,
  fingerprint text NOT NULL,
  document_id uuid NOT NULL,
  version integer NOT NULL,
  PRIMARY KEY (user_id,key),
  FOREIGN KEY (document_id,version) REFERENCES physics_text_versions(document_id,version)
);
