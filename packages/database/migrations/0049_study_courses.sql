-- A course is a classic read straight through. One row per person per course,
-- holding how many of its phrases have been answered right, in order. It only
-- ever moves forward, and only the server moves it: answering a step right
-- advances it inside the same transaction that judges the answer.
CREATE TABLE study_courses (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course text NOT NULL,
  step integer NOT NULL DEFAULT 0 CHECK (step >= 0),
  PRIMARY KEY (user_id, course)
);
