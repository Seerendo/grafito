-- The text of a document was kept only up to its first 24,000 characters, for the search and for
-- assistants. Those that were cut are indexed again, whole (src/domain/search-text.ts). Meanwhile
-- what the search had of them stays.
delete from index_state
where user_id in (select user_id from content_index where chars >= 24000);
delete from content_index where chars >= 24000;
