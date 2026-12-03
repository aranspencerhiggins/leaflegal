-- Drip-feed blog articles (3 Dec 2026). Every new AutoSEO article gets a release time instead of going live at once.
-- Each UK calendar day has a quota of 1 to 7 articles, picked pseudo-randomly from the date so it never changes once set.
-- The site only shows posts whose published_at has passed (api/_lib/autoseo.js), so queued posts stay hidden, out of
-- the blog list and out of /blog-sitemap.xml until their day comes. No cron needed.

create or replace function public.blog_day_quota(d date) returns int
language sql immutable as $$ select (abs(hashtext('leaflegal-blog-' || d::text)) % 7) + 1 $$;

-- Give post p_id the next free slot (today first) and return it. An advisory lock stops two webhook deliveries
-- landing in the same slot.
create or replace function public.blog_schedule(p_id bigint) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  d date := (now() at time zone 'Europe/London')::date;
  used int;
  t timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('blog_schedule'));
  loop
    select count(*) into used from blog_posts
      where status = 'published' and id <> p_id
        and (published_at at time zone 'Europe/London')::date = d
        and published_at >= now() - interval '2 days';
    exit when used < blog_day_quota(d);
    d := d + 1;
  end loop;
  -- a random time between 07:00 and 21:00 UK time that day, never in the past
  t := greatest(now(), ((d::timestamp + interval '7 hours' + random() * interval '14 hours') at time zone 'Europe/London'));
  update blog_posts set published_at = t where id = p_id;
  return t;
end $$;
revoke all on function public.blog_schedule(bigint) from public, anon, authenticated;
