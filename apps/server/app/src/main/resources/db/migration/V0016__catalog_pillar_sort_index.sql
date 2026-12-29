CREATE INDEX IF NOT EXISTS idx_problems_published_pillar_sort
    ON catalog.problems (domain_id, pillar, sort_key ASC, doc_id ASC)
    WHERE visibility = 'published';
