-- What a comment of a package brings: files, which are kept with those of the package, and
-- documents, which are cited in it. Taking one out of the package takes it out of its comment.
create table if not exists work_comment_item (
  comment_id text not null references work_comment(id) on delete cascade,
  file_id text references work_file(id) on delete cascade,
  document_id text references work_document(id) on delete cascade,
  check ((file_id is null) <> (document_id is null))
);
create unique index if not exists work_comment_item_file on work_comment_item (file_id)
  where file_id is not null;
create unique index if not exists work_comment_item_document
  on work_comment_item (comment_id, document_id) where document_id is not null;
create index if not exists work_comment_item_cited on work_comment_item (document_id)
  where document_id is not null;
