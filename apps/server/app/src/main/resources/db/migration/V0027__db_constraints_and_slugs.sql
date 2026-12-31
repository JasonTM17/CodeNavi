-- C26b: bounded column CHECK constraints for learning/support/contest and the separate
-- support internal note. Additive and safe for fresh installs and existing rows.
ALTER TABLE support.tickets
    ADD COLUMN IF NOT EXISTS internal_note TEXT;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_support_tickets_domain_len') THEN
        ALTER TABLE support.tickets
            ADD CONSTRAINT ck_support_tickets_domain_len
            CHECK (char_length(domain_id) BETWEEN 1 AND 160);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_support_tickets_idempotency_len') THEN
        ALTER TABLE support.tickets
            ADD CONSTRAINT ck_support_tickets_idempotency_len
            CHECK (char_length(idempotency_key) BETWEEN 1 AND 128);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_support_tickets_category_len') THEN
        ALTER TABLE support.tickets
            ADD CONSTRAINT ck_support_tickets_category_len
            CHECK (char_length(category) BETWEEN 1 AND 64);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_support_tickets_summary_len') THEN
        ALTER TABLE support.tickets
            ADD CONSTRAINT ck_support_tickets_summary_len
            CHECK (char_length(summary) BETWEEN 1 AND 2000);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_support_tickets_resolution_note_len') THEN
        ALTER TABLE support.tickets
            ADD CONSTRAINT ck_support_tickets_resolution_note_len
            CHECK (resolution_note IS NULL OR char_length(resolution_note) <= 2000);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_support_tickets_internal_note_len') THEN
        ALTER TABLE support.tickets
            ADD CONSTRAINT ck_support_tickets_internal_note_len
            CHECK (internal_note IS NULL OR char_length(internal_note) <= 2000);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_learning_drafts_domain_len') THEN
        ALTER TABLE learning.drafts
            ADD CONSTRAINT ck_learning_drafts_domain_len
            CHECK (char_length(domain_id) BETWEEN 1 AND 160);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_learning_drafts_language_len') THEN
        ALTER TABLE learning.drafts
            ADD CONSTRAINT ck_learning_drafts_language_len
            CHECK (char_length(language) BETWEEN 1 AND 64);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_learning_drafts_content_bytes') THEN
        ALTER TABLE learning.drafts
            ADD CONSTRAINT ck_learning_drafts_content_bytes
            CHECK (octet_length(content) <= 262144);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_learning_preferences_domain_len') THEN
        ALTER TABLE learning.preferences
            ADD CONSTRAINT ck_learning_preferences_domain_len
            CHECK (char_length(domain_id) BETWEEN 1 AND 160);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_learning_preferences_payload_bytes') THEN
        ALTER TABLE learning.preferences
            ADD CONSTRAINT ck_learning_preferences_payload_bytes
            CHECK (pg_column_size(settings) <= 300000);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_contest_contests_title_len') THEN
        ALTER TABLE contest.contests
            ADD CONSTRAINT ck_contest_contests_title_len
            CHECK (char_length(title) BETWEEN 1 AND 200);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_contest_contests_slug_len') THEN
        ALTER TABLE contest.contests
            ADD CONSTRAINT ck_contest_contests_slug_len
            CHECK (char_length(slug) BETWEEN 1 AND 120);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_contest_clarifications_question_len') THEN
        ALTER TABLE contest.clarifications
            ADD CONSTRAINT ck_contest_clarifications_question_len
            CHECK (char_length(question) BETWEEN 1 AND 2000);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_contest_clarifications_answer_len') THEN
        ALTER TABLE contest.clarifications
            ADD CONSTRAINT ck_contest_clarifications_answer_len
            CHECK (answer IS NULL OR char_length(answer) <= 2000);
    END IF;
END
$$;
