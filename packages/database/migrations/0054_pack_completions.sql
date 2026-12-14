-- Durable per-release evidence, separate from the one account-wide badge.
CREATE TABLE pack_completions (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  release_id uuid NOT NULL REFERENCES pack_releases,
  completed_at timestamptz NOT NULL DEFAULT now(),
  journaled_at timestamptz,
  PRIMARY KEY(user_id,release_id)
);
-- Preserve evidence from the flat map pilot, including retired versions.
INSERT INTO pack_completions(user_id,release_id,completed_at)
 SELECT s.user_id,l.release_id,max(s.completed_at)
 FROM pack_release_lessons l JOIN learning_sessions s
 ON s.lesson_id=l.item_id AND s.lesson_version=l.item_version
 WHERE s.status='completed' AND EXISTS (
   SELECT 1 FROM pack_release_places p WHERE p.release_id=l.release_id AND p.entry)
 GROUP BY s.user_id,l.release_id
 HAVING count(*)=(SELECT count(*) FROM pack_release_lessons m WHERE m.release_id=l.release_id);
