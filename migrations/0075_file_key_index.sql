-- Who holds a stored file is asked by its key: a document given to somebody else keeps the key it
-- had, and its previous owner can no longer use it (see src/server/transfer.ts).
create index if not exists vault_doc_file_key on vault_doc (file_key) where file_key is not null;
create index if not exists vault_doc_version_file_key on vault_doc_version (file_key)
  where file_key is not null;
