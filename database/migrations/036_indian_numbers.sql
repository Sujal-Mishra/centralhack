-- Only Indian mobile numbers: ten digits starting with 6 to 9, with or without +91, 91 or 0 in front. Null for anything
-- else. A number from another country saved before this stays until somebody changes that person's details.
create or replace function app.tidy_phone(p text) returns text language sql immutable set search_path = '' as
$$ select case when v ~ '^(\+91|91|0)?[6-9][0-9]{9}$' then right(v, 10) end from regexp_replace(coalesce(p, ''), '[ ().-]', '', 'g') v $$;
