# Personal data

What Grafito keeps about a person, where, for how long, and how they take it or
it is deleted. It describes what the software does. Whoever runs an
installation decides why the data is used and answers for the law that applies
to it (in Ecuador, the LOPDP); this page is not legal advice nor a statement of
compliance.

Everything stays in your installation. Grafito sends nothing to its authors.
Linked to a Hub, it tells it [its name, version and the figures its administrator chose, and no personal data](FEDERATION.md#what-travels).
If that administrator also delegates its users, whoever operates the Hub [sees their names, emails and
roles](FEDERATION.md#asking-a-node), and the Hub does not keep them.

## What is kept

| Data                                                                                                                                        | Where (tables)                                                                   | Until                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, email, language, preferences, first sign-in, last activity                                                                            | `user`, `app_profile`, `app_user_role`, `desktop_layout`                         | The account is deleted                                                                                                                                                                                    |
| Password (hashed), external sign-in tokens (encrypted)                                                                                      | `account`                                                                        | The account is deleted                                                                                                                                                                                    |
| Sessions: IP address and browser                                                                                                            | `session`                                                                        | They expire, or are closed                                                                                                                                                                                |
| Personal tokens (only their hash)                                                                                                           | `api_token`                                                                      | Revoked, or the account is deleted                                                                                                                                                                        |
| Organizations, roles                                                                                                                        | `app_org_member`, `app_user_role`                                                | Removed from them                                                                                                                                                                                         |
| Folders, notes, files, versions, trash, tables                                                                                              | `vault_*`, `data_*`, `doc_index`, `folder_class`, the object storage and Grafeno | Deleted and out of the trash, or [file cleanup](OPERATIONS.md#file-cleanup)                                                                                                                               |
| What was shared, with whom, and who opened it                                                                                               | `share_*`, `access_event`, `access_grant_log`                                    | The share or the document is deleted                                                                                                                                                                      |
| Comments and signatures                                                                                                                     | `doc_comment`, `doc_signature*`                                                  | The document is deleted                                                                                                                                                                                   |
| Email accounts (password encrypted), messages, contacts                                                                                     | `mail_*`, and the attachments in the object storage                              | The account is removed; `history_days` limits how far back messages are brought                                                                                                                           |
| Calendars, events and who they are shared with; mail waiting to go out                                                                      | `calendar*`, `mail_scheduled`                                                    | The person deletes them, or the account is deleted (what they wrote in an organization's calendar stays, with their name)                                                                                 |
| Chat: conversations, who is in them, what each one read, messages, reactions                                                                | `chat_*`                                                                         | The person deletes a message (its files go too), or the limits (days, or messages per conversation) of **Seguridad → Limpieza automática**. When an account is deleted, what it wrote stays with its name |
| Chat keys: the public key of each person, and the private one and those of the conversations, encrypted so that the server cannot open them | `chat_identity`, `chat_key`                                                      | The person makes a new key, leaves the conversation, or the account is deleted                                                                                                                            |
| Requests to save a copy of a conversation, and until when each is allowed                                                                   | `chat_backup_request`                                                            | The conversation or the account is deleted                                                                                                                                                                |
| Notifications of the bell: what it was, about what and who did it                                                                           | `notice`                                                                         | 90 days, cleared by the person, or the account is deleted                                                                                                                                                 |
| Video calls: who was in them and when, and who recorded them                                                                                | `call_room`, `call_person`, `call_recording`                                     | 30 days after the call, or the account is deleted                                                                                                                                                         |
| What is written in a video call                                                                                                             | `call_message`                                                                   | The call ends                                                                                                                                                                                             |
| Recordings of video calls: the voice and the picture of those who were in them                                                              | A document, where whoever recorded put it                                        | The person deletes it, like any document                                                                                                                                                                  |
| Git links (token encrypted)                                                                                                                 | `git_link*`                                                                      | The link is removed                                                                                                                                                                                       |
| Who did what, from which IP address                                                                                                         | `audit_event`, `app_log`                                                         | The retention of **Auditoría**, 7 to 3650 days                                                                                                                                                            |
| Federation: who asked another instance for what, and the name of the person, role or organization it was about                              | `federation_operation`, `federation_inbox`, `federation_event`                   | 90 days after it ends, or what **Federación** says                                                                                                                                                        |
| Federation: to which other instances a person went, and since when                                                                          | `federation_subject`                                                             | The account is deleted; the row stays without the person                                                                                                                                                  |
| Federation: who came from another instance, with the name it gave                                                                           | `federation_guest`, and an account                                               | The account is deleted; whoever was never approved, 7 days                                                                                                                                                |
| Projects: who is in each project and team, and what they changed in it                                                                      | `project_member`, `work_team_member`, `work_change`, `work_person`               | They leave, or the project is deleted. With the account deleted, the history keeps the name it had                                                                                                        |
| Projects: what is written in a work package, its fields, files, comments and votes, by whom, and who has it                                 | `work_package`, `work_comment`, `work_file`, `work_approval_vote`                | 30 days after it goes to the trash, or with its project. With the account deleted, its name stays                                                                                                         |
| Projects: the views somebody saved: what they ask for, never what they find                                                                 | `work_view`                                                                      | They remove it, or their account or the project is deleted                                                                                                                                                |
| Projects: baselines, a copy of the titles, dates and effort of a plan at one moment, with the name of who made it                           | `project_baseline`, `project_baseline_item`, `project_baseline_dependency`       | Who manages the project deletes it, or the project is deleted for good. The name stays when the account is deleted                                                                                        |
| Projects: the working calendar of a person: their hours, and the days they do not work or work otherwise, never why                         | `work_calendar`, `work_calendar_exception`                                       | They change it, or the account is deleted. Only that person reads and changes it. It is not yet in the download of one's data                                                                             |
| Forms: what people without an account answered                                                                                              | `data_row`, in the table of whoever made the form                                | The row or the table is deleted                                                                                                                                                                           |
| All of it, in the backups                                                                                                                   | `./backups` and the remote copy                                                  | `BACKUP_KEEP_DAYS`                                                                                                                                                                                        |

Passwords, tokens and keys are never shown nor exported. See
[SECURITY.md](SECURITY.md).

## Taking one's data

**Cuenta → Datos de la cuenta → Descargar todos mis datos** gives a `.zip`:

- `datos/`: one JSON file per subject (account, sessions, tokens without their
  value, folders, documents, shares in both directions, comments, signatures,
  activity, email accounts without their password, contacts, their chat conversations…), and the email
  messages, what they wrote in the chat (not the text that is end-to-end encrypted) and table rows with one JSON object per line. Attachments go in
  `datos/correo/adjuntos` and `datos/chat/adjuntos`.
- `documentos/`, `papelera/` and `versiones/`: the files themselves, notes as
  `.md`.

Only the person can ask for it, for their own account; an administrator has no
such button for someone else. It takes what their role lets them download, and
leaves out the contents of folders whose
[classification](../README.md#classifying-folders) does not allow downloading
(their names are still listed). The limit is 4 GB or 65,535 files: past that,
download the folders one by one. Each download is in **Auditoría**.

## Correcting and deleting

- The person corrects their name and email in **Cuenta**. With LDAP, OAuth or
  SSO, they are corrected at the provider.
- Emptying the trash deletes a document, its versions, its bytes and its text in
  the index. Backups keep it until they expire.
- An administrator deletes accounts in **Usuarios y permisos**.
- The activity log keeps the name of who acted until its retention ends, also
  when the account is gone: it is what the log is for.

## Less data

- Set the audit's retention to what you need, and `history_days` of each email
  account.
- Classify the folders with other people's personal data as **Confidencial** or
  **Restringido**.
- Encrypt [the files](OPERATIONS.md#encrypted-files), [the
  backups](OPERATIONS.md#encrypted-copies) and the disk.
