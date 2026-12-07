-- Grafeno is the search engine: Postgres no longer answers text searches over notes, so the
-- trigram indexes of 0019 only made every save of a note slower. The pg_trgm extension stays.
drop index if exists vault_doc_title_trgm;
drop index if exists vault_doc_content_trgm;
