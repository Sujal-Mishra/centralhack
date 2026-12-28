-- VIT accounts mostly end the name with the registration number, but some have it in front, in brackets or after a
-- dash. It is found wherever it stands, in capitals or not, but never inside a longer word or number.
create function app.reg_in(p_name text) returns text language sql immutable set search_path = '' as
$$ select upper(substring(p_name from '(?i)(?<![0-9a-z])([0-9]{2}[a-z]{3}[0-9]{4})(?![0-9a-z])')) $$;
revoke all on function app.reg_in(text) from public;
grant execute on function app.reg_in(text) to yantra_api;

-- The name without that number and what surrounds it. A name without a number stays exactly as it is.
create or replace function app.clean(p_name text) returns text language sql immutable set search_path = '' as $$
  select case when p_name ~* '(?<![0-9a-z])[0-9]{2}[a-z]{3}[0-9]{4}(?![0-9a-z])'
    then btrim(regexp_replace(p_name, '[][\s(){}<>,;:/|_–—-]*(?<![0-9a-z])[0-9]{2}[a-z]{3}[0-9]{4}(?![0-9a-z])[][\s(){}<>,;:/|_–—-]*', ' ', 'i')) else p_name end
$$;
