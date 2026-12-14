-- The desktop view's own state per person (src/server/desktop.ts, src/domain/vault/desktop-layout.ts).
--
-- desktop_layout: where the icons of one desktop sit once the person arranged them. `place` names
-- the desktop ("start", "personal:root", "personal:<portfolio>", "shared", "spaces",
-- "share:<share>:<portfolio>"); `layout` is a JSON object of icon key -> {col, row}. A desktop
-- without a row is arranged automatically.
-- app_profile.desktop_wallpaper: "", "preset:<id>" or "doc:<vault document id>".

create table if not exists desktop_layout (
  user_id text not null references "user" ("id") on delete cascade,
  place text not null,
  layout text not null,
  updated_at bigint not null,
  primary key (user_id, place)
);

alter table app_profile add column if not exists desktop_wallpaper text;
