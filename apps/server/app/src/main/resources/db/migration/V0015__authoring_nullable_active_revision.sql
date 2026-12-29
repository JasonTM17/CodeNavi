-- Allow clearing authoring.publications.active_revision_id when archiving the active revision
-- (expand-only migration; preserves existing FK semantics via PostgreSQL MATCH SIMPLE).
ALTER TABLE authoring.publications
    ALTER COLUMN active_revision_id DROP NOT NULL;
