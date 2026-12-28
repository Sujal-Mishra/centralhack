-- Lets the admin list be filtered by role without reading everyone. The other filters and lookups are covered
-- by the indexes behind the primary keys and unique columns.
create index on app.users (role, email);
