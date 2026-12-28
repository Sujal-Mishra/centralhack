-- The tick for "only teams that have submitted" is now only on the Panels page, where it also places them. Rounds that
-- had it from their settings get both parts.
update app.rounds set auto_panels = true where submitted_only and not auto_panels and published_at is null;
