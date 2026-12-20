ALTER TABLE coach_requests ADD session_id TEXT;
--> statement-breakpoint
ALTER TABLE coach_requests ADD response_summary TEXT;
--> statement-breakpoint
ALTER TABLE coach_requests ADD applied_at INTEGER;
--> statement-breakpoint
ALTER TABLE coach_requests ADD applied_summary TEXT;
--> statement-breakpoint
UPDATE coach_requests
SET session_id = COALESCE(session_id, json_extract(proposal, '$.sessionId')),
    response_summary = COALESCE(response_summary, json_extract(proposal, '$.reply'))
WHERE proposal IS NOT NULL AND proposal LIKE '{%';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS coach_requests_owner_session_created ON coach_requests(owner, session_id, created_at);
