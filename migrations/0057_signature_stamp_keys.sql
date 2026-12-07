-- PDF stamp lineage for signatures; see src/server/signature.ts and src/domain/signature-rules.ts.
--
-- doc_signature.file_before / file_after: the PDF the request's current stamp was applied to and
-- the stamped result; emptied when the owner rejects the signature.
-- doc_signature_stamp: every stamp ever made (before -> after), kept after a rejection so the
-- lineage of an older version restored later can still be followed.
-- doc_signature_copy: a PDF copied under a new key (a restored version, a reverted stamp) ->
-- the key it copies. Following copies and stamps back from the current file tells whether a
-- signature is part of it. Requests signed before this migration have no stamp and fall back
-- to doc_signature_file.

alter table doc_signature add column if not exists file_before text;
alter table doc_signature add column if not exists file_after text;

create table if not exists doc_signature_stamp (
  owner_id text not null,
  doc_id text not null,
  file_after text not null,
  file_before text not null,
  signature_id text not null,
  primary key (owner_id, doc_id, file_after)
);

create table if not exists doc_signature_copy (
  owner_id text not null,
  doc_id text not null,
  file_key text not null,
  source_key text not null,
  primary key (owner_id, doc_id, file_key)
);
