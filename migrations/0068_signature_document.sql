-- Signatures are asked for on a copy of the PDF, so the original is never stamped; see
-- src/server/signature-copy.ts. One row per copy: the document it was made from and that
-- document's PDF at the time. A request on the same original uses its current copy while the
-- original has not changed and the copy is still there; current marks that one.

create table if not exists doc_signature_document (
  owner_id text not null,
  doc_id text not null,
  source_doc_id text not null,
  source_key text not null,
  created_at bigint not null,
  current boolean not null default true,
  primary key (owner_id, doc_id)
);

create unique index if not exists doc_signature_document_current
  on doc_signature_document (owner_id, source_doc_id, source_key) where current;
