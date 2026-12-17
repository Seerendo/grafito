-- Encrypted files (docs/adr/0001-file-encryption.md). A storage key with a row here is encrypted
-- and its bytes are at `location`; one without a row is stored as it is, at the key itself.
create table if not exists blob_crypto (
  storage_key text primary key,
  location text not null unique,
  format integer not null,
  -- The file's key, sealed with the master key together with the storage key, parts and sha256.
  sealed_key text not null,
  parts text not null,
  size bigint not null,
  sha256 text not null,
  created_at timestamptz not null default now()
);

-- Uploads in progress: the file's key is needed for each part.
create table if not exists blob_upload (
  storage_key text not null,
  upload_id text not null,
  location text not null,
  sealed_key text not null,
  created_at timestamptz not null default now(),
  primary key (storage_key, upload_id)
);

create table if not exists blob_upload_part (
  storage_key text not null,
  upload_id text not null,
  part integer not null,
  etag text not null,
  size bigint not null,
  primary key (storage_key, upload_id, part, etag),
  foreign key (storage_key, upload_id) references blob_upload on delete cascade
);
