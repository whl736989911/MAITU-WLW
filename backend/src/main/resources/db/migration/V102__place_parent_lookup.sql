-- Subtree filters start at a parent ID, not at a tenant/archive bucket.
CREATE INDEX idx_places_parent_lookup ON places(parent_place_id);
