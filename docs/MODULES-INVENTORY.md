# Modules: inventory

What Grafito did when the modules began (version 1.0.0 and what came after it, 139 migrations), and the module of
[MODULES-DESIGN.md](MODULES-DESIGN.md) each thing belongs to. This page is for reading. What holds is in two files:

- `src/domain/modules/catalog.ts` says the module of each thing. Something new has to be in it, or in what one of its
  entries already covers.
- `tests/server/modules-start.json` is this same list. `tests/server/modules.test.ts` reads the code, the tools and a
  migrated database, and fails when something has no module or has two, or when something of the list is gone.

|                    | Server functions | Routes | Assistant tools | Background work | Windows | Notices | Permissions |  Tables |
| ------------------ | ---------------: | -----: | --------------: | --------------: | ------: | ------: | ----------: | ------: |
| `nucleo`           |              169 |     25 |              26 |               6 |      14 |       4 |          24 |      65 |
| `vinculos`         |                  |        |               2 |                 |         |         |           1 |         |
| `grafo`            |                7 |        |               4 |               2 |       1 |         |           1 |       2 |
| `descubrimiento`   |                4 |        |                 |               1 |         |         |           1 |       5 |
| `mermaid`          |                  |        |                 |                 |         |         |             |         |
| `tablas`           |               25 |      9 |              16 |                 |         |       1 |           1 |       6 |
| `aplicaciones`     |               11 |      1 |               9 |                 |         |         |           1 |       1 |
| `office`           |                2 |      2 |               1 |                 |         |         |           1 |         |
| `firmas`           |                9 |        |                 |                 |         |         |           1 |       5 |
| `dibujos`          |                2 |      1 |                 |                 |         |         |           1 |         |
| `latex`            |                3 |        |               3 |                 |         |         |           1 |         |
| `calendario`       |               23 |      1 |               7 |               1 |       2 |       1 |           1 |       5 |
| `chat`             |               33 |      2 |                 |               2 |       2 |       4 |           1 |       9 |
| `videollamadas`    |               25 |      3 |                 |               2 |       2 |       8 |           2 |       8 |
| `correo`           |               38 |      5 |              17 |               2 |       2 |         |           1 |      15 |
| `proyectos`        |              159 |     16 |              20 |               9 |       2 |      16 |           5 |      61 |
| `mesa`             |               15 |      3 |                 |               4 |         |         |             |       9 |
| `git`              |                5 |      1 |                 |               2 |         |         |           1 |       2 |
| `api`              |                  |      5 |                 |                 |         |         |           1 |         |
| `asistentes`       |                  |      1 |                 |                 |         |         |           1 |         |
| `webdav`           |                  |      2 |                 |                 |         |         |           1 |         |
| `federacion`       |               60 |     11 |                 |               2 |         |       6 |           1 |      33 |
| `inventario`       |                8 |      1 |                 |                 |       2 |       1 |           3 |       4 |
| `salud`            |                9 |      1 |                 |                 |       2 |         |           3 |      15 |
| `salud-admision`   |                1 |        |                 |                 |         |         |           1 |       2 |
| `salud-citas`      |                6 |        |                 |                 |         |         |           1 |       2 |
| `salud-enfermeria` |                6 |        |                 |                 |         |         |           1 |       2 |
| `salud-consulta`   |                5 |        |                 |                 |         |         |           1 |       2 |
| **Total**          |          **625** | **90** |         **105** |          **33** |  **29** |  **41** |      **58** | **253** |

In the background work, `start…` is a loop, `look:…` one of the things a loop looks at, and the rest is what is claimed so that one
replica does it. In the windows, `place:…` is an icon of the desktop.

## What has no test

Looked for in the tests by feature of the README, on 2026-12-30. These have none that runs them, or only part of them, so turning
their module off and on would not show what breaks. What phase 1 needed was written with it
(`tests/server/git-sync.test.ts`, `tests/e2e/modules.e2e.mjs`), phase 2 the same (`tests/server/personal-data.test.ts`), and phase 4 the files of a synchronized portfolio, **Puentes** and the forms for chosen people (`tests/server/modules-documents.test.ts`). **Each one gets its test before the phase that touches its module.**

| Module   | Without a test                                                | What there is | Before phase |
| -------- | ------------------------------------------------------------- | ------------- | -----------: |
| `correo` | Accounts of Google and Microsoft (they need the real service) | IMAP and SMTP |            — |

## nucleo

**Server functions** (169)

- `admin`: accessState, adminState, adminUsers, checkExtensions, createInitialAdmin, createRole, createVaultUser, deleteRole, deleteVaultUser, listPlugins, markPasswordChanged, pluginOrgs, probeSources, removeSecondFactor, renameRole, resendVaultAccess, searchDocuments, sessionProfile, setPluginEnabled, setPluginReach, setRolePermission, setSourceEnabled, syncDocuments, systemLogs, systemSnapshot, updateVaultUser
- `api-tokens`: createApiToken, myApiTokens, revokeApiToken
- `audit`: auditExport, auditPage, saveAuditRetention
- `auth`: authMethods, authState, saveAuthProvider, testLdap, testSso
- `clamav`: clamavAdminState, probeClamav, saveClamavSettings
- `classification`: classPolicyState, folderClassState, mayExport, saveClassPolicy, setFolderClass
- `comments`: addDocComment, docComments, removeDocComment
- `desktop`: desktopState, saveDesktopLayout
- `directory`: addFromDirectory, searchDirectory
- `document-access`: documentAccess, followFolderAccess, setDocumentOrgAccess, setDocumentPersonAccess
- `export`: portfolioZipLink, sharedZipLink
- `file-encryption`: encryptExistingFiles, enterRecoveryCode, fileEncryptionAdminState, showRecoveryCode
- `file-rules`: extensionRules, saveExtensionRules, saveUploadLimit, uploadLimit
- `files`: fileLink, viewerEvent
- `history`: docHistory, docVersion, docViewers, documentTimeline, editSharedDoc, notePresence, restoreDocVersion, trashList, trashPurge, trashRestore
- `index`: indexStatus, reindexContent
- `mail`: mailPreferences, mailState, revealAccessNote, saveMailPreferences, saveMailSettings, sendTestMail
- `notices`: noticeClear, noticeList, noticeOpen
- `organize`: findCopies
- `orgs`: createOrgFn, deleteOrgFn, moveOrgFn, orgState, orgsState, renameOrgFn, setOrgMemberFn
- `personal-data`: personalDataLink
- `properties`: sharedProperties
- `retention`: retentionPreview, retentionState, saveRetention
- `session`: accountState, revokeOwnLease, saveAppearance, savePreferences, sessionPulse, setSessionTtl, storageReport, updateAccount
- `share`: myShares, orgShareMemberList, orgSharesToManage, publicDocContent, publicPlaces, publishShared, revokePublicShare, revokeShareGrant, setOrgShareAccess, setPublicExcluded, setShare, setSharedLink, shareOrgs, shareOutside, shareTrail, shareUsers, sharedDocContent, sharedWithMe, withdrawShareOffer
- `shared-move`: moveShared
- `space-report`: assignedPeople, assignedSpaceReport, assignedWorkspaces
- `space`: addSharedFile, colorSharedPortfolio, createSharedNote, createSharedPortfolio, mySpace, portfolioSpace, portfolioSpacesPage, replicateWorkspaceAccess, setDefaultUserSpace, setMemberAccess, setMemberSpace, setPortfolioSpace, setUserSpace, setWorkspaceAccess, setWorkspaceDownload, setWorkspaceOrgAccess, userSpaces
- `transfer`: moveToWorkspace, pasteItems, transferVault
- `vault`: importFolder, importNote, pullVault, pushVault, reportImport
- `workspace-trash`: deleteSharedDoc, deleteSharedPortfolio, myWorkspaceTrashes, workspaceTrashList, workspaceTrashPurge, workspaceTrashRestore
- `workspace`: createOrgWorkspace, setWorkspaceAdmin, setWorkspaceSpace, workspaceCandidates, workspaceOverview

**Routes** (25): `/`, `/acceso`, `/access`, `/account`, `/admin`, `/api/account/data`, `/api/auth/$`, `/api/chat/stream`, `/api/files/$id`, `/api/files/uploads`, `/api/files/uploads/complete`, `/api/files/uploads/part`, `/api/health`, `/api/live`, `/api/portfolios/$id/download`, `/api/public/$token/tree`, `/api/shared/$id/download`, `/api/shared/$id/tree`, `/compartidos`, `/compartidos/$shareId`, `/cuenta`, `/login`, `/p/$token`, `/shared`, `/shared/$shareId`

**Assistant tools** (26): `add_comment`, `create_note`, `create_portfolio`, `delete_file`, `delete_note`, `delete_portfolio`, `list_comments`, `list_notes`, `list_portfolios`, `list_shares`, `list_trash`, `list_versions`, `markdown_guide`, `move_document`, `note_outline`, `read_note`, `read_version`, `restore_from_trash`, `search_notes`, `set_org_member_permission`, `set_permission`, `set_visibility`, `update_note`, `update_note_section`, `update_portfolio`, `whoami`

**Background work** (6): `content-index`, `notices-tidy`, `setup-admin`, `startContentIndex`, `startNotifier`, `startTidying`

**Windows** (14): `account`, `admin`, `document`, `folder`, `module`, `place:admin`, `place:personal`, `place:shared`, `place:spaces`, `place:trash`, `share`, `shared-doc`, `shares`, `trash`

**Notices** (4): `comment`, `share`, `taken`, `transfer`

**Permissions** (24): `admin.access`, `auth.manage`, `files.delete`, `files.download`, `files.upload`, `mail.manage`, `monitor.view`, `notes.create`, `notes.delete`, `notes.edit`, `notes.export`, `notes.read`, `notes.share`, `orgs.manage`, `plugins.manage`, `portfolios.manage`, `roles.manage`, `security.manage`, `session.manage`, `sources.manage`, `space.manage`, `users.create`, `users.delete`, `users.update`

**Tables** (65): `access_event`, `access_grant_log`, `account`, `api_token`, `app_admin`, `app_lease`, `app_log`, `app_org`, `app_org_member`, `app_permission`, `app_plugin`, `app_profile`, `app_role`, `app_role_permission`, `app_secret_note`, `app_setting`, `app_source`, `app_temp_access`, `app_user_role`, `audit_event`, `auth_provider`, `blob_crypto`, `blob_deletion`, `blob_migration_failure`, `blob_upload`, `blob_upload_part`, `content_index`, `desktop_layout`, `doc_comment`, `doc_index`, `file_blob`, `folder_class`, `index_run`, `index_state`, `module_org`, `notice`, `published_doc`, `published_portfolio`, `session`, `share_grant`, `share_item`, `share_org_grant`, `share_org_member`, `share_public_exclusion`, `space_member`, `space_portfolio`, `space_user`, `trash_link`, `twoFactor`, `upload_claim`, `user`, `vault_derivation`, `vault_doc`, `vault_doc_version`, `vault_portfolio`, `vault_state`, `verification`, `workspace`, `workspace_access`, `workspace_default_access`, `workspace_doc_access`, `workspace_doc_default`, `workspace_download`, `workspace_effective_access`, `workspace_person`

## vinculos

**Assistant tools** (2): `link_documents`, `link_pdf_phrase`

**Permissions** (1): `links.manage`

## grafo

**Server functions** (7)

- `graph`: graphCheckProjects, graphEdges, graphIncoming, graphState, graphStatus, publicGraph, rebuildGraph

**Assistant tools** (4): `graph_neighbors`, `graph_overview`, `graph_path`, `graph_related`

**Background work** (2): `graph-sync`, `startGraphSync`

**Windows** (1): `graph`

**Permissions** (1): `graph.view`

**Tables** (2): `graph_analysis`, `graph_sync`

## descubrimiento

**Server functions** (4)

- `discovery`: discoveryFeed
- `organize`: recommendFolder
- `smart-spaces`: smartSpaces
- `topics`: searchTopics

**Background work** (1): `discovery-profile`

**Permissions** (1): `discovery.use`

**Tables** (5): `discovery_alert`, `discovery_passage`, `discovery_profile`, `discovery_watch`, `smart_space`

## mermaid

Drawn by the browser inside a note. The server has nothing of its own for it.

## tablas

**Server functions** (25)

- `table`: invitedFormFile, invitedFormOpen, invitedFormSubmit, publicFormFile, publicFormOpen, publicFormSubmit, tableAddRows, tableAttach, tableChanges, tableDeleteField, tableDeleteRows, tableFormActivity, tableFormPeople, tableMoveField, tableOpen, tableRefChoices, tableRevokeForm, tableRowHistory, tableSaveField, tableSaveForm, tableSaveLayout, tableSearchTexts, tableShownColumns, tableUpdateCell, tableUpdateRows

**Routes** (9): `/api/v1/tables`, `/api/v1/tables/$id`, `/api/v1/tables/$id/fields`, `/api/v1/tables/$id/rows`, `/api/v1/tables/$id/rows/$rowId`, `/api/v1/tables/$id/rows/$rowId/history`, `/f/$token`, `/forms/$token`, `/formularios/$token`

**Assistant tools** (16): `add_table_column`, `add_table_row`, `create_table`, `create_table_dashboard`, `delete_table_column`, `delete_table_row`, `link_tables`, `list_table_charts`, `list_table_columns`, `move_table_chart`, `move_table_column`, `query_table`, `remove_table_chart`, `save_table_chart`, `set_table_cell`, `update_table_column`

**Notices** (1): `form`

**Permissions** (1): `tables.use`

**Tables** (6): `data_field`, `data_form`, `data_form_invite`, `data_meta`, `data_row`, `data_row_history`

## aplicaciones

**Server functions** (11)

- `app-link`: appLink, appPublish, appUnpublish, publicAppOpen, publicAppTable
- `app`: appFromTable, appOpen, appPropose, appRows, appSave, appSharedTables

**Routes** (1): `/a/$token`

**Assistant tools** (9): `create_app`, `create_app_from_tables`, `publish_app`, `read_app`, `remove_app_card`, `remove_app_page`, `save_app_card`, `save_app_page`, `set_app_tables`

**Permissions** (1): `apps.use`

**Tables** (1): `app_link`

## office

**Server functions** (2)

- `office`: officeSession, officeStatus

**Routes** (2): `/wopi/files/$id`, `/wopi/files/$id/contents`

**Assistant tools** (1): `create_office_file`

**Permissions** (1): `office.use`

## firmas

**Server functions** (9)

- `signature`: answerSignature, askSignatures, myPendingSignatures, placeSignature, rejectSignature, removeSignature, signPdf, signaturePeople, signatureState

**Permissions** (1): `signatures.use`

**Tables** (5): `doc_signature`, `doc_signature_copy`, `doc_signature_document`, `doc_signature_file`, `doc_signature_stamp`

## dibujos

**Server functions** (2)

- `drawing`: readDrawing, saveDrawing

**Routes** (1): `/api/drawings/$id`

**Permissions** (1): `drawings.use`

## latex

**Server functions** (3)

- `latex`: compileLatexDoc, readLatex, saveLatex

**Assistant tools** (3): `create_latex`, `save_latex_pdf`, `update_latex`

**Permissions** (1): `latex.use`

## calendario

**Server functions** (23)

- `calendar`: calendarAlerts, calendarCreate, calendarDelete, calendarDeleteEvent, calendarEvent, calendarEvents, calendarExport, calendarFindMail, calendarFindPeople, calendarImport, calendarInvite, calendarLeave, calendarMailEvents, calendarMarkDone, calendarOutside, calendarPeople, calendarPreference, calendarRename, calendarSaveEvent, calendarSearch, calendarShare, calendarState, calendarUninvite

**Routes** (1): `/calendar`

**Assistant tools** (7): `complete_reminder`, `create_event`, `delete_event`, `list_calendars`, `list_events`, `search_events`, `update_event`

**Background work** (1): `calendar-alerts`

**Windows** (2): `calendar`, `place:calendar`

**Notices** (1): `calendar`

**Permissions** (1): `calendar.use`

**Tables** (5): `calendar`, `calendar_event`, `calendar_org_grant`, `calendar_pref`, `calendar_user_grant`

## chat

**Server functions** (33)

- `chat`: chatBackup, chatBackupPage, chatChange, chatChangeBackup, chatChangeGroup, chatChoices, chatCreateGroup, chatDropFile, chatIdentity, chatInvite, chatItems, chatKeys, chatList, chatMembers, chatMessages, chatOnline, chatOpenDirect, chatOutside, chatPass, chatPeople, chatPosting, chatPutKeys, chatReact, chatRead, chatRetention, chatSealed, chatSearch, chatSend, chatSetPosting, chatTyping, chatUninvite, chatVault, saveChatRetention

**Routes** (2): `/api/chat/files/$id`, `/chat`

**Background work** (2): `chat-files`, `chat-retention`

**Windows** (2): `chat`, `place:chat`

**Notices** (4): `backup`, `backup-given`, `group`, `mention`

**Permissions** (1): `chat.use`

**Tables** (9): `chat_backup_request`, `chat_conversation`, `chat_file`, `chat_identity`, `chat_key`, `chat_member`, `chat_message`, `chat_posting`, `chat_reaction`

## videollamadas

**Server functions** (25)

- `calls`: callBefore, callEnd, callEnter, callInvite, callLeave, callLimits, callOfConversation, callPeople, callPerson, callPlaces, callReach, callRecord, callSay, callStart, callState, callStopRecord, callsCalendarShow, callsInCalendar, callsList, planDo, planEnter, planRead, planSave, plansList, saveCallLimits

**Routes** (3): `/api/calls/hook`, `/api/calls/recordings/$id/$step`, `/calls`

**Background work** (2): `calls`, `startCalls`

**Windows** (2): `calls`, `place:calls`

**Notices** (8): `call-moved`, `call-off`, `call-out`, `call-planned`, `call-soon`, `recording`, `recording-cut`, `recording-lost`

**Permissions** (2): `calls.record`, `calls.use`

**Tables** (8): `call_message`, `call_person`, `call_plan`, `call_plan_package`, `call_plan_person`, `call_recording`, `call_recording_part`, `call_room`

## correo

**Server functions** (38)

- `mailbox`: mailAccountAction, mailAddImap, mailArchive, mailArchiveTargets, mailAttachChoices, mailAttachment, mailCalendars, mailDelete, mailDeleteEvent, mailDiscardUploads, mailEvents, mailFindCalendars, mailFolderCreate, mailFolderDelete, mailFolderRename, mailFolderSync, mailFoldersRefresh, mailInvitation, mailMark, mailMessage, mailMessages, mailMove, mailOAuthFinish, mailOAuthStart, mailRecipients, mailRefresh, mailRespondEvent, mailRespondInvitation, mailSaveDraft, mailSaveEvent, mailSchedule, mailScheduled, mailScheduledAct, mailSend, mailShowCalendar, mailState, mailThread, mailUpdateAccount

**Routes** (5): `/api/mail/attachments/$id`, `/api/mail/oauth/callback`, `/correo`, `/mail`, `/mail/calendar`

**Assistant tools** (17): `archive_mail`, `cancel_scheduled_mail`, `create_calendar_event`, `create_mail_folder`, `find_recipients`, `list_calendar_events`, `list_mail_accounts`, `list_mail_folders`, `list_scheduled_mail`, `mark_mail`, `move_mail`, `read_mail`, `read_mail_thread`, `save_mail_attachment`, `save_mail_draft`, `search_mail`, `wait_for_mail`

**Background work** (2): `mail-gc`, `mail-scheduler`

**Windows** (2): `mail`, `place:mail`

**Permissions** (1): `mailbox.use`

**Tables** (15): `mail_account`, `mail_archive_reference`, `mail_attachment`, `mail_calendar`, `mail_contact`, `mail_folder`, `mail_job`, `mail_message`, `mail_message_location`, `mail_notice`, `mail_oauth_state`, `mail_profile`, `mail_scheduled`, `mail_sync_state`, `mail_worker`

## proyectos

**Server functions** (159)

- `baselines`: baselineCompare, baselineDrawn, baselineList, baselineMake, baselineRemove
- `code`: packageCode, repoChange, repoLink, reposList
- `elsewhere`: citationAdd, citationRemove, citationsRead
- `findings`: findingMake, findingsList, packageFindings, sourceChange, sourceSave
- `imports`: importDifference, importMove, importOpenProject, importRead, importReport, importSettings, importTake, importsList
- `links`: projectChat, projectChatLink, projectChatOptions, workCalendarShow, workCards, workCodes, workInCalendar, workOffer, workPlaces
- `load`: loadBehind, loadRead
- `packages`: packageChanges, packageComment, packageCommentSet, packageCreate, packageDocument, packageDocumentRemove, packageDocuments, packageDuplicate, packageFileRemove, packageForm, packageMove, packagePerson, packagePurge, packageRedact, packageRelate, packageRestore, packageState, packageStep, packageTrash, packageUnrelate, packageUpdate, packageVote, packageWithdraw, packagesFind, packagesList
- `planning`: planChange, planRead, workCalendar, workCalendarSave
- `progress`: packageProgress, projectProgress, projectProgressSet
- `projects`: projectArchive, projectCandidates, projectChanges, projectChoiceSave, projectChoices, projectCode, projectCreate, projectDelete, projectMemberAdd, projectMemberSet, projectOrgsSave, projectPeople, projectRoleRightsSave, projectRoleSave, projectState, projectUpdate, projectsList, teamCreate, teamMemberSet, teamPeople, teamUpdate, teamsState
- `proposals`: proposalApply, proposalDiscard, proposalLook, proposalsRead
- `rules`: ruleRemove, ruleRuns, ruleSave, ruleSwitch, ruleTry, rulesList
- `shown`: projectShow, projectShown, projectShownPreview, projectUnshow
- `sprints`: sprintEnd, sprintRead, sprintRemove, sprintRetro, sprintSave, sprintStart, sprintsList
- `time`: myTime, timeAdd, timeChange, timeDecide, timeOf, timeRemove
- `versions`: versionDelete, versionNotesDraft, versionRead, versionRoadmap, versionWrite
- `work-graph`: workAround
- `work-hooks`: hookAgain, hookDeliveries, hookPing, hookSave, hookSet, hooksList
- `work-notices`: noticeChoices, noticeChoicesSave
- `work-setup`: flowBehind, flowDrop, flowMove, flowPublish, flowReview, flowSave, projectTypeUse, versionRemove, versionSave, versionsList, workFieldSave, workFormSave, workSetup, workTypeSave
- `work-views`: workBoard, workCounts, workDrop, workExport, workFind, workGroups, workLeave, workMany, workOptions, workReport, workSteps, workViewRemove, workViewSave, workViews

**Routes** (16): `/api/projects/export/$id`, `/api/projects/files/$id`, `/api/projects/findings/$id`, `/api/projects/hook/$id`, `/api/projects/import/$id`, `/api/v1/projects`, `/api/v1/projects/$ref`, `/api/v1/projects/$ref/members`, `/api/v1/work-packages`, `/api/v1/work-packages/$ref`, `/api/v1/work-packages/$ref/comments`, `/api/v1/work-packages/$ref/documents`, `/api/v1/work-packages/$ref/history`, `/api/v1/work-packages/$ref/relations`, `/api/v1/work-packages/$ref/transitions`, `/projects`

**Assistant tools** (20): `comment_work_package`, `create_project`, `create_work_package`, `link_project_document`, `link_work_packages`, `list_project_options`, `list_projects`, `list_work_packages`, `log_work_time`, `propose_work_plan`, `read_project`, `read_project_schedule`, `read_work_calendar`, `read_work_package`, `read_workload`, `set_project_member`, `set_work_calendar`, `simulate_schedule_change`, `transition_work_package`, `update_work_package`

**Background work** (9): `look:imports`, `look:rules`, `look:webhooks`, `startRules`, `work-dates`, `work-imports`, `work-mail`, `work-rules-dates`, `work-tidy`

**Windows** (2): `place:projects`, `projects`

**Notices** (16): `project`, `work-approval`, `work-approved`, `work-assigned`, `work-blocked`, `work-dates`, `work-due`, `work-due-many`, `work-free`, `work-late`, `work-late-many`, `work-planned`, `work-rejected`, `work-rule`, `work-rule-paused`, `work-state`

**Permissions** (5): `projects.admin`, `projects.create`, `projects.use`, `resources.manage`, `resources.view`

**Tables** (61): `project`, `project_baseline`, `project_baseline_dependency`, `project_baseline_item`, `project_chat`, `project_code`, `project_member`, `project_org_enabled`, `project_role`, `project_role_type`, `project_shown`, `project_sprint`, `project_sprint_day`, `project_type`, `project_version`, `work_alias`, `work_approval`, `work_approval_vote`, `work_calendar`, `work_calendar_exception`, `work_change`, `work_choice`, `work_code`, `work_comment`, `work_comment_item`, `work_dependency`, `work_document`, `work_elsewhere`, `work_event`, `work_field`, `work_file`, `work_finding`, `work_finding_source`, `work_flow`, `work_flow_version`, `work_graph_queue`, `work_graph_state`, `work_hook`, `work_hook_delivery`, `work_import`, `work_import_item`, `work_import_row`, `work_mail`, `work_notice_choice`, `work_package`, `work_person`, `work_proposal`, `work_relation`, `work_repo`, `work_repo_delivery`, `work_rule`, `work_rule_run`, `work_rule_version`, `work_team`, `work_team_member`, `work_time_change`, `work_time_entry`, `work_told`, `work_type`, `work_type_field`, `work_view`

## mesa

**Server functions** (15)

- `desk-portal`: portalAnswer, portalAsk, portalConfirm, portalOpen, portalPending, portalRate, portalTicket
- `desk`: deskQueueSave, deskQueueSwitch, deskQueues, deskRequesterErase, deskSlaSave, deskTicket, deskTicketOpen, deskTickets

**Routes** (3): `/desk/$slug`, `/desk/c/$token`, `/desk/t/$token`

**Background work** (4): `desk`, `desk-clocks`, `desk:*`, `look:desk`

**Tables** (9): `desk_clock`, `desk_confirm`, `desk_mail`, `desk_pause`, `desk_queue`, `desk_requester`, `desk_sla`, `desk_state`, `desk_ticket`

## git

**Server functions** (5)

- `git`: gitLinkState, gitLinkedPortfolios, removeGitLink, saveGitLink, syncGitNow

**Routes** (1): `/api/git/hook/$id`

**Background work** (2): `git-sync`, `startGitSync`

**Permissions** (1): `git.sync`

**Tables** (2): `git_link`, `git_link_file`

## api

**Routes** (5): `/api/v1/me`, `/api/v1/notes`, `/api/v1/notes/$id`, `/api/v1/notes/$id/file`, `/api/v1/portfolios`

**Permissions** (1): `api.use`

## asistentes

**Routes** (1): `/api/mcp`

**Permissions** (1): `mcp.use`

## webdav

**Routes** (2): `/dav`, `/dav/$`

**Permissions** (1): `webdav.use`

## federacion

**Server functions** (60)

- `agent-keys`: makeAgentKey, myAgentKeys, revokeAgentKey
- `federation`: askException, askNode, askProjectsEverywhere, assignPolicy, cancelCommand, cancelInvite, changePlan, commandNode, decideException, decideGuest, decideNode, decideReceived, decideRule, deletePolicy, federationSection, hideShownProject, hubState, introduceInstances, inviteNode, joinHub, keepRecoveryCode, leaveHub, markRestored, newRecoveryCode, nodeHistory, nodeState, operatorCandidates, orgCandidates, pauseLink, publishPolicy, readCode, recoverHub, renameInstance, rotateKey, saveDelegated, saveKeptDays, saveOperator, savePeer, saveReleases, turnPeople
- `visits`: endMyTravel, guestHomes, hearFrom, hideFromOutside, lookAt, myTravels, openFromOutside, openOffered, placesToCite, placesToHear, placesToLook, placesToSearch, searchPass, sharedFromOutside, stopFromOutside, travel, travelTo

**Routes** (11): `/api/federation/calendar`, `/api/federation/mcp`, `/api/federation/news`, `/api/federation/search`, `/api/federation/search-worker`, `/api/federation/v1/$action`, `/api/federation/work`, `/federation/go`, `/federation/in`, `/federation/open`, `/federation/to`

**Background work** (2): `federation_releases`, `startFederation`

**Notices** (6): `federation`, `invite`, `joined`, `update-new`, `update-now`, `update-soon`

**Permissions** (1): `federation.share`

**Tables** (33): `federation_agent_key`, `federation_alert`, `federation_calendar_view`, `federation_card`, `federation_delegation`, `federation_event`, `federation_guest`, `federation_inbox`, `federation_introduction`, `federation_invitation`, `federation_invite`, `federation_key`, `federation_letter`, `federation_link`, `federation_listen`, `federation_metric`, `federation_node`, `federation_nonce`, `federation_offer`, `federation_operation`, `federation_operator`, `federation_peer`, `federation_policy`, `federation_policy_assignment`, `federation_policy_received`, `federation_policy_version`, `federation_post`, `federation_remote_reference`, `federation_remote_stop`, `federation_self`, `federation_status`, `federation_subject`, `federation_update`

## inventario

The first module made after the registry (phase 7), so it was not there when the modules began.

**Server functions** (8)

- `stock`: recordStockMove, saveStockItem, saveStockPlace, stockItem, stockItems, stockMoves, stockPlaces, stockReach

**Routes** (1): `/stock`

**Windows** (2): `place:stock`, `stock`

**Notices** (1): `stock-low`

**Permissions** (3): `stock.manage`, `stock.move`, `stock.use`

**Tables** (4): `stock_item`, `stock_level`, `stock_move`, `stock_place`

## salud

A family (`within`): its parts are shown under it, and its window has their sections. [HIS-DESIGN.md](HIS-DESIGN.md).

**Server functions** (9)

- `clinic`: clinicAccesses, clinicPatient, clinicPatients, clinicReach
- `clinic-catalog`: clinicCatalog, clinicCodes, loadClinicCodes, saveClinicCatalog, saveClinicRequired

**Routes** (1): `/clinic`

**Windows** (2): `clinic`, `place:clinic`

**Permissions** (3): `clinic.manage`, `clinic.supervise`, `clinic.use`

**Tables** (15): `clinic_access`, `clinic_background`, `clinic_background_version`, `clinic_catalog`, `clinic_code`, `clinic_code_source`, `clinic_graph_queue`, `clinic_institution`, `clinic_kin`, `clinic_patient`, `clinic_patient_document`, `clinic_patient_term`, `clinic_patient_version`, `clinic_secret`, `clinic_service`

## salud-admision

Within `salud`.

**Server functions** (1)

- `clinic-admission`: saveClinicPatient

**Permissions** (1): `clinic.register`

**Tables** (2): `clinic_encounter`, `clinic_encounter_event`

## salud-citas

Within `salud`.

**Server functions** (6)

- `clinic-appointments`: clinicAppointment, clinicAppointments, clinicCalendarShow, clinicInCalendar, clinicSlots, moveClinicAppointment, patientAppointments, saveClinicAppointment

**Permissions** (1): `clinic.appoint`

**Tables** (2): `clinic_appointment`, `clinic_appointment_event`

## salud-enfermeria

Within `salud`.

**Server functions** (6)

- `clinic-nursing`: nursingHistory, nursingRecord, nursingRecords, nursingWaiting, saveNursingRecord, stageClinicAppointment

**Permissions** (1): `clinic.nurse`

**Tables** (2): `clinic_nursing`, `clinic_nursing_version`

## salud-consulta

Within `salud`.

**Server functions** (5)

- `clinic-care`: careRecord, careRecords, careWaiting, clinicalRecord, saveCareRecord

**Permissions** (1): `clinic.practise`

**Tables** (2): `clinic_care`, `clinic_care_version`
