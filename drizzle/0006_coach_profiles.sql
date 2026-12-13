-- Private optional context for Tell coach, separated from workout templates.
CREATE TABLE IF NOT EXISTS coach_profiles (owner TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, profile TEXT NOT NULL);
