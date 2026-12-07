-- PDF stamp file keys per signature request; see src/server/signature.ts and
-- src/domain/signature-rules.ts. file_before is the PDF the stamp was applied to, file_after the
-- stamped result. When the owner rejects a signature and the current PDF is still file_after,
-- file_before goes back as a new version, taking the stamp out. Requests signed before this
-- migration keep both empty and are only reopened.

alter table doc_signature add column if not exists file_before text;
alter table doc_signature add column if not exists file_after text;
