-- Titles are looked up by name (wiki links, a free title, a reference by name): an ordered
-- index answers those without reading the table. Not a text index: no words, no scan.
create index if not exists vault_doc_title_key
  on vault_doc (user_id, lower(title) text_pattern_ops) where not deleted;

-- Each vault's indexing mark: every document at or below this revision is in Grafeno
-- (server/index/run.ts), so a pass reads only what changed instead of the whole vault table.
create table if not exists index_state (
  user_id text primary key,
  rev bigint not null default -1
);

-- Notes now live in Grafeno under their own ids, in new namespaces: index them again.
delete from content_index;
