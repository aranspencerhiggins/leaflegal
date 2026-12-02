-- Blog articles from AutoSEO (api/autoseo.js webhook), rendered at /blog and /blog/<slug> by api/blog-render.js.
-- Server key only (RLS on, no policies). status: published | held (off-limits topic, see hold_reason).
-- To take a post down: update public.blog_posts set status = 'held', hold_reason = 'Removed by hand' where slug = '...';
create table if not exists public.blog_posts (
  id bigserial primary key,
  autoseo_id bigint unique,
  slug text not null unique,
  title text not null,
  description text not null default '',
  html text not null,
  faqs jsonb not null default '[]',
  area text,
  keywords text[] not null default '{}',
  img text,
  img_alt text,
  infographic text,
  src_hero text,
  src_infographic text,
  read_mins int not null default 2,
  status text not null default 'published' check (status in ('published', 'held')),
  hold_reason text,
  published_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists blog_posts_live on public.blog_posts (status, published_at desc);
alter table public.blog_posts enable row level security;

-- Public bucket for article images (copied from AutoSEO so we never hotlink)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('blog', 'blog', true, 8388608, array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'])
on conflict (id) do nothing;
