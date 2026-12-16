-- The theme and the design each person chose for their own account (src/app/theme.ts,
-- src/domain/design.ts). Empty: the browser's own choice, then the installation's design.

alter table app_profile add column if not exists theme text;
alter table app_profile add column if not exists design text;
