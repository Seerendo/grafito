-- Second factor of local accounts (Better Auth's two-factor plugin, src/lib/auth/server.ts). The
-- secret and the recovery codes are encrypted with BETTER_AUTH_SECRET.
alter table "user" add column if not exists "twoFactorEnabled" boolean default false;

create table if not exists "twoFactor" (
  "id" text not null primary key,
  "secret" text not null,
  "backupCodes" text not null,
  "userId" text not null references "user" ("id") on delete cascade,
  "verified" boolean default true,
  "failedVerificationCount" integer default 0,
  "lockedUntil" timestamptz
);
create unique index if not exists "twoFactor_userId_idx" on "twoFactor" ("userId");
