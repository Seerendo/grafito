-- Conversations: messages are grouped by account and thread (thread_id: Gmail's thread,
-- Graph's conversation, or for IMAP the first Message-ID of References). IMAP messages stored
-- before get theirs as the worker reads their headers again.
create index if not exists mail_message_thread on mail_message (account_id, thread_id);
