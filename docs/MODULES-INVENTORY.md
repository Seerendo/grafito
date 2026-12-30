# Modules: inventory

What Grafito does at `effbffc` (version 1.0.0, 139 migrations), and the module of
[MODULES-DESIGN.md](MODULES-DESIGN.md) each thing belongs to. A script read it from the code and stopped at whatever had
no module. Phase 0 turns it into a test; until then this page is a picture of that day.

|                  | Windows | Routes | Server functions | Assistant tools | Background work | Notices | Permissions |  Tables |
| ---------------- | ------: | -----: | ---------------: | --------------: | --------------: | ------: | ----------: | ------: |
| `nucleo`         |       8 |     25 |              167 |              26 |               5 |       4 |          28 |      67 |
| `vinculos`       |         |        |                  |               2 |                 |         |           1 |         |
| `grafo`          |       1 |        |                7 |               4 |               1 |         |           1 |       2 |
| `descubrimiento` |         |        |                4 |                 |               1 |         |             |       5 |
| `mermaid`        |         |        |                  |                 |                 |         |             |         |
| `tablas`         |         |      9 |               25 |              16 |                 |       1 |             |       6 |
| `aplicaciones`   |         |      1 |               11 |               9 |                 |         |             |       1 |
| `office`         |         |      2 |                2 |               1 |                 |         |             |         |
| `firmas`         |         |        |                9 |                 |                 |         |             |       5 |
| `dibujos`        |         |      1 |                2 |                 |                 |         |             |         |
| `latex`          |         |        |                3 |               3 |                 |         |             |         |
| `calendario`     |       1 |      1 |               23 |               7 |               1 |       1 |           1 |       5 |
| `chat`           |       1 |      2 |               33 |                 |               2 |       4 |           1 |       9 |
| `videollamadas`  |       1 |      3 |               25 |                 |               1 |       8 |           2 |       8 |
| `correo`         |       1 |      6 |               38 |              17 |               3 |         |           2 |      15 |
| `proyectos`      |       1 |     16 |              159 |              20 |               8 |      16 |           5 |      61 |
| `mesa`           |         |      3 |               15 |                 |               3 |         |             |       8 |
| `git`            |         |      1 |                5 |                 |               1 |         |           1 |       2 |
| `api`            |         |      5 |                  |                 |                 |         |           1 |         |
| `asistentes`     |         |      1 |                  |                 |                 |         |             |         |
| `webdav`         |         |      2 |                  |                 |                 |         |             |         |
| `federacion`     |         |     11 |               60 |                 |               4 |       6 |           1 |      33 |
| **Total**        |  **14** | **89** |          **588** |         **105** |          **30** |  **40** |      **44** | **227** |

Background work is by hand, from the loops of `src/server/background.ts` and the mail worker. The rest is read.

## nucleo

**Windows** (8): `folder`, `shares`, `share`, `document`, `shared-doc`, `trash`, `admin`, `account`

**Routes** (25): `__root.tsx`, `acceso.tsx`, `access.tsx`, `account.tsx`, `admin.tsx`, `api/account/data.ts`, `api/auth/$.ts`, `api/chat/stream.ts`, `api/files/$id.ts`, `api/files/uploads.complete.ts`, `api/files/uploads.part.ts`, `api/files/uploads.ts`, `api/health.ts`, `api/portfolios/$id.download.ts`, `api/public/$token.tree.ts`, `api/shared/$id.download.ts`, `api/shared/$id.tree.ts`, `compartidos/$shareId.tsx`, `compartidos/index.tsx`, `cuenta.tsx`, `index.tsx`, `login.tsx`, `p/$token.tsx`, `shared/$shareId.tsx`, `shared/index.tsx`

**Server functions** (167)

- `admin`: accessState, createInitialAdmin, sessionProfile, adminState, adminUsers, markPasswordChanged, setRolePermission, setPluginEnabled, setSourceEnabled, checkExtensions, listPlugins, probeSources, syncDocuments, searchDocuments, createVaultUser, resendVaultAccess, removeSecondFactor, updateVaultUser, deleteVaultUser, createRole, renameRole, deleteRole, systemSnapshot, systemLogs
- `api-tokens`: myApiTokens, createApiToken, revokeApiToken
- `audit`: auditPage, auditExport, saveAuditRetention
- `auth`: authState, saveAuthProvider, testLdap, testSso, authMethods
- `clamav`: clamavAdminState, saveClamavSettings, probeClamav
- `classification`: folderClassState, setFolderClass, classPolicyState, saveClassPolicy, mayExport
- `comments`: docComments, addDocComment, removeDocComment
- `desktop`: desktopState, saveDesktopLayout
- `directory`: searchDirectory, addFromDirectory
- `document-access`: documentAccess, setDocumentPersonAccess, setDocumentOrgAccess, followFolderAccess
- `export`: portfolioZipLink, sharedZipLink
- `file-encryption`: fileEncryptionAdminState, showRecoveryCode, enterRecoveryCode, encryptExistingFiles
- `file-rules`: extensionRules, saveExtensionRules, uploadLimit, saveUploadLimit
- `files`: fileLink, viewerEvent
- `history`: documentTimeline, docHistory, docVersion, restoreDocVersion, editSharedDoc, notePresence, docViewers, trashList, trashRestore, trashPurge
- `index`: indexStatus, reindexContent
- `mail`: mailState, saveMailSettings, sendTestMail, mailPreferences, saveMailPreferences, revealAccessNote
- `notices`: noticeList, noticeOpen, noticeClear
- `organize`: findCopies
- `orgs`: orgsState, orgState, createOrgFn, renameOrgFn, moveOrgFn, deleteOrgFn, setOrgMemberFn
- `personal-data`: personalDataLink
- `properties`: sharedProperties
- `retention`: retentionState, retentionPreview, saveRetention
- `session`: sessionPulse, revokeOwnLease, setSessionTtl, accountState, saveAppearance, savePreferences, updateAccount, storageReport
- `share`: myShares, shareUsers, shareOrgs, setShare, shareOutside, withdrawShareOffer, revokeShareGrant, revokePublicShare, shareTrail, publicPlaces, setPublicExcluded, publishShared, sharedWithMe, sharedDocContent, setSharedLink, publicDocContent, orgSharesToManage, orgShareMemberList, setOrgShareAccess
- `shared-move`: moveShared
- `space-report`: assignedSpaceReport, assignedWorkspaces, assignedPeople
- `space`: portfolioSpace, setMemberSpace, setMemberAccess, setWorkspaceAccess, setWorkspaceOrgAccess, setWorkspaceDownload, replicateWorkspaceAccess, setPortfolioSpace, userSpaces, portfolioSpacesPage, setUserSpace, setDefaultUserSpace, mySpace, createSharedNote, addSharedFile, createSharedPortfolio, colorSharedPortfolio
- `transfer`: pasteItems, transferVault, moveToWorkspace
- `vault`: pushVault, importFolder, importNote, reportImport, pullVault
- `workspace-trash`: myWorkspaceTrashes, workspaceTrashList, workspaceTrashRestore, workspaceTrashPurge, deleteSharedDoc, deleteSharedPortfolio
- `workspace`: workspaceOverview, workspaceCandidates, createOrgWorkspace, setWorkspaceSpace, setWorkspaceAdmin

**Assistant tools** (26): `whoami`, `list_portfolios`, `list_notes`, `search_notes`, `read_note`, `create_note`, `note_outline`, `markdown_guide`, `update_note_section`, `update_note`, `create_portfolio`, `delete_note`, `delete_file`, `delete_portfolio`, `move_document`, `update_portfolio`, `list_trash`, `restore_from_trash`, `list_versions`, `read_version`, `list_comments`, `add_comment`, `list_shares`, `set_permission`, `set_visibility`, `set_org_member_permission`

**Background work** (5): notifier: notices by mail, purge of notes, retention, file upkeep, sweep of the bell (inside the pass of the chat today), content-index, index orphans, secret rotation

**Notices** (4): `share`, `taken`, `transfer`, `comment`

**Permissions** (28): `notes.read`, `notes.create`, `notes.edit`, `notes.delete`, `notes.export`, `notes.share`, `files.upload`, `files.download`, `files.delete`, `portfolios.manage`, `admin.access`, `vault.read`, `vault.write`, `sources.manage`, `plugins.manage`, `users.create`, `users.update`, `users.delete`, `roles.manage`, `session.manage`, `monitor.view`, `orgs.manage`, `auth.manage`, `ai.use`, `ai.manage`, `mail.manage`, `space.manage`, `security.manage`

**Tables** (67): `access_event`, `access_grant_log`, `account`, `ai_conversation`, `ai_credential`, `ai_profile`, `ai_provider`, `api_token`, `app_admin`, `app_lease`, `app_log`, `app_org`, `app_org_member`, `app_permission`, `app_plugin`, `app_profile`, `app_role`, `app_role_permission`, `app_secret_note`, `app_setting`, `app_source`, `app_temp_access`, `app_user_role`, `audit_event`, `auth_provider`, `blob_crypto`, `blob_deletion`, `blob_migration_failure`, `blob_upload`, `blob_upload_part`, `content_index`, `desktop_layout`, `doc_comment`, `doc_index`, `file_blob`, `folder_class`, `index_run`, `index_state`, `notice`, `ocr_text`, `published_doc`, `published_portfolio`, `session`, `share_grant`, `share_item`, `share_org_grant`, `share_org_member`, `share_public_exclusion`, `space_member`, `space_portfolio`, `space_user`, `trash_link`, `twoFactor`, `upload_claim`, `user`, `vault_derivation`, `vault_doc`, `vault_doc_version`, `vault_portfolio`, `vault_state`, `verification`, `workspace`, `workspace_access`, `workspace_default_access`, `workspace_doc_access`, `workspace_doc_default`, `workspace_download`

## vinculos

**Assistant tools** (2): `link_pdf_phrase`, `link_documents`

**Permissions** (1): `links.manage`

## grafo

**Windows** (1): `graph`

**Server functions** (7)

- `graph`: graphState, graphEdges, graphIncoming, publicGraph, graphStatus, graphCheckProjects, rebuildGraph

**Assistant tools** (4): `graph_overview`, `graph_neighbors`, `graph_path`, `graph_related`

**Background work** (1): graph-sync

**Permissions** (1): `graph.view`

**Tables** (2): `graph_analysis`, `graph_sync`

## descubrimiento

**Server functions** (4)

- `discovery`: discoveryFeed
- `organize`: recommendFolder
- `smart-spaces`: smartSpaces
- `topics`: searchTopics

**Background work** (1): discovery-profile

**Tables** (5): `discovery_alert`, `discovery_passage`, `discovery_profile`, `discovery_watch`, `smart_space`

## mermaid

## tablas

**Routes** (9): `api/v1/tables.$id.fields.ts`, `api/v1/tables.$id.rows.$rowId.history.ts`, `api/v1/tables.$id.rows.$rowId.ts`, `api/v1/tables.$id.rows.ts`, `api/v1/tables.$id.ts`, `api/v1/tables.ts`, `f/$token.tsx`, `forms/$token.tsx`, `formularios/$token.tsx`

**Server functions** (25)

- `table`: tableOpen, tableChanges, tableSaveField, tableMoveField, tableDeleteField, tableAddRows, tableUpdateCell, tableUpdateRows, tableDeleteRows, tableSaveLayout, tableRowHistory, tableSaveForm, tableFormPeople, tableRevokeForm, tableFormActivity, tableRefChoices, tableShownColumns, tableAttach, tableSearchTexts, publicFormOpen, publicFormSubmit, publicFormFile, invitedFormOpen, invitedFormSubmit, invitedFormFile

**Assistant tools** (16): `create_table`, `query_table`, `add_table_row`, `set_table_cell`, `list_table_columns`, `add_table_column`, `update_table_column`, `link_tables`, `delete_table_column`, `delete_table_row`, `move_table_column`, `list_table_charts`, `save_table_chart`, `create_table_dashboard`, `move_table_chart`, `remove_table_chart`

**Notices** (1): `form`

**Tables** (6): `data_field`, `data_form`, `data_form_invite`, `data_meta`, `data_row`, `data_row_history`

## aplicaciones

**Routes** (1): `a/$token.tsx`

**Server functions** (11)

- `app-link`: publicAppOpen, publicAppTable, appLink, appPublish, appUnpublish
- `app`: appOpen, appRows, appSave, appPropose, appSharedTables, appFromTable

**Assistant tools** (9): `create_app`, `create_app_from_tables`, `read_app`, `save_app_page`, `remove_app_page`, `set_app_tables`, `save_app_card`, `remove_app_card`, `publish_app`

**Tables** (1): `app_link`

## office

**Routes** (2): `wopi/files/$id.contents.ts`, `wopi/files/$id.ts`

**Server functions** (2)

- `office`: officeStatus, officeSession

**Assistant tools** (1): `create_office_file`

## firmas

**Server functions** (9)

- `signature`: signatureState, signaturePeople, askSignatures, answerSignature, placeSignature, removeSignature, rejectSignature, signPdf, myPendingSignatures

**Tables** (5): `doc_signature`, `doc_signature_copy`, `doc_signature_document`, `doc_signature_file`, `doc_signature_stamp`

## dibujos

**Routes** (1): `api/drawings/$id.ts`

**Server functions** (2)

- `drawing`: readDrawing, saveDrawing

## latex

**Server functions** (3)

- `latex`: readLatex, saveLatex, compileLatexDoc

**Assistant tools** (3): `create_latex`, `update_latex`, `save_latex_pdf`

## calendario

**Windows** (1): `calendar`

**Routes** (1): `calendar.tsx`

**Server functions** (23)

- `calendar`: calendarState, calendarFindMail, calendarEvents, calendarMailEvents, calendarSearch, calendarEvent, calendarSaveEvent, calendarDeleteEvent, calendarMarkDone, calendarAlerts, calendarCreate, calendarRename, calendarDelete, calendarPreference, calendarLeave, calendarPeople, calendarFindPeople, calendarShare, calendarOutside, calendarInvite, calendarUninvite, calendarExport, calendarImport

**Assistant tools** (7): `list_calendars`, `list_events`, `search_events`, `create_event`, `update_event`, `complete_reminder`, `delete_event`

**Background work** (1): calendar-alerts

**Notices** (1): `calendar`

**Permissions** (1): `calendar.use`

**Tables** (5): `calendar`, `calendar_event`, `calendar_org_grant`, `calendar_pref`, `calendar_user_grant`

## chat

**Windows** (1): `chat`

**Routes** (2): `api/chat/files.$id.ts`, `chat.tsx`

**Server functions** (33)

- `chat`: chatList, chatPass, chatMessages, chatSend, chatChange, chatRead, chatReact, chatSearch, chatTyping, chatOnline, chatItems, chatChoices, chatDropFile, chatPeople, chatOpenDirect, chatOutside, chatInvite, chatUninvite, chatCreateGroup, chatMembers, chatChangeGroup, chatPosting, chatSetPosting, chatBackup, chatChangeBackup, chatBackupPage, chatVault, chatIdentity, chatKeys, chatPutKeys, chatSealed, chatRetention, saveChatRetention

**Background work** (2): chat-retention, chat-files

**Notices** (4): `mention`, `group`, `backup`, `backup-given`

**Permissions** (1): `chat.use`

**Tables** (9): `chat_backup_request`, `chat_conversation`, `chat_file`, `chat_identity`, `chat_key`, `chat_member`, `chat_message`, `chat_posting`, `chat_reaction`

## videollamadas

**Windows** (1): `calls`

**Routes** (3): `api/calls/hook.ts`, `api/calls/recordings.$id.$step.ts`, `calls.tsx`

**Server functions** (25)

- `calls`: callsList, callOfConversation, callStart, callBefore, callReach, callEnter, callState, callLeave, callInvite, callSay, callPerson, callEnd, callPeople, plansList, planRead, planSave, planDo, planEnter, callsInCalendar, callsCalendarShow, callPlaces, callRecord, callStopRecord, callLimits, saveCallLimits

**Background work** (1): calls

**Notices** (8): `recording`, `recording-cut`, `recording-lost`, `call-planned`, `call-moved`, `call-off`, `call-out`, `call-soon`

**Permissions** (2): `calls.use`, `calls.record`

**Tables** (8): `call_message`, `call_person`, `call_plan`, `call_plan_package`, `call_plan_person`, `call_recording`, `call_recording_part`, `call_room`

## correo

**Windows** (1): `mail`

**Routes** (6): `api/mail/attachments/$id.ts`, `api/mail/oauth/callback.ts`, `correo.tsx`, `mail.calendar.tsx`, `mail.index.tsx`, `mail.tsx`

**Server functions** (38)

- `mailbox`: mailState, mailMessages, mailMessage, mailThread, mailMark, mailDelete, mailMove, mailAddImap, mailUpdateAccount, mailAccountAction, mailFolderSync, mailFoldersRefresh, mailFolderCreate, mailFolderRename, mailFolderDelete, mailOAuthStart, mailOAuthFinish, mailAttachment, mailArchiveTargets, mailArchive, mailAttachChoices, mailSend, mailSchedule, mailScheduled, mailScheduledAct, mailDiscardUploads, mailRecipients, mailCalendars, mailFindCalendars, mailShowCalendar, mailEvents, mailSaveEvent, mailDeleteEvent, mailSaveDraft, mailRespondEvent, mailInvitation, mailRespondInvitation, mailRefresh

**Assistant tools** (17): `list_scheduled_mail`, `cancel_scheduled_mail`, `list_mail_accounts`, `search_mail`, `read_mail`, `list_mail_folders`, `create_mail_folder`, `read_mail_thread`, `move_mail`, `mark_mail`, `archive_mail`, `save_mail_attachment`, `wait_for_mail`, `find_recipients`, `save_mail_draft`, `list_calendar_events`, `create_calendar_event`

**Background work** (3): mail-scheduler, mail-gc, mail-sync worker

**Permissions** (2): `mailbox.use`, `mailbox.manage`

**Tables** (15): `mail_account`, `mail_archive_reference`, `mail_attachment`, `mail_calendar`, `mail_contact`, `mail_folder`, `mail_job`, `mail_message`, `mail_message_location`, `mail_notice`, `mail_oauth_state`, `mail_profile`, `mail_scheduled`, `mail_sync_state`, `mail_worker`

## proyectos

**Windows** (1): `projects`

**Routes** (16): `api/projects/export/$id.ts`, `api/projects/files.$id.ts`, `api/projects/findings/$id.ts`, `api/projects/hook/$id.ts`, `api/projects/import/$id.ts`, `api/v1/projects.$ref.members.ts`, `api/v1/projects.$ref.ts`, `api/v1/projects.ts`, `api/v1/work-packages.$ref.comments.ts`, `api/v1/work-packages.$ref.documents.ts`, `api/v1/work-packages.$ref.history.ts`, `api/v1/work-packages.$ref.relations.ts`, `api/v1/work-packages.$ref.transitions.ts`, `api/v1/work-packages.$ref.ts`, `api/v1/work-packages.ts`, `projects.tsx`

**Server functions** (159)

- `baselines`: baselineList, baselineMake, baselineCompare, baselineDrawn, baselineRemove
- `code`: reposList, repoLink, repoChange, packageCode
- `elsewhere`: citationsRead, citationAdd, citationRemove
- `findings`: findingsList, sourceSave, sourceChange, findingMake, packageFindings
- `imports`: importsList, importRead, importSettings, importOpenProject, importMove, importReport, importDifference, importTake
- `links`: projectChat, projectChatOptions, projectChatLink, workCodes, workCards, workOffer, workPlaces, workInCalendar, workCalendarShow
- `load`: loadRead, loadBehind
- `packages`: packagesList, packagesFind, packageForm, packageDocuments, packageState, packageChanges, packageCreate, packageUpdate, packageStep, packageVote, packageWithdraw, packageDuplicate, packageMove, packageTrash, packageRestore, packagePurge, packagePerson, packageRelate, packageUnrelate, packageComment, packageCommentSet, packageDocument, packageDocumentRemove, packageFileRemove, packageRedact
- `planning`: planRead, planChange, workCalendar, workCalendarSave
- `progress`: projectProgress, projectProgressSet, packageProgress
- `projects`: projectsList, projectState, projectChanges, projectChoices, projectCode, projectCreate, projectUpdate, projectArchive, projectDelete, projectCandidates, projectPeople, projectMemberAdd, projectMemberSet, teamsState, teamCreate, teamUpdate, teamMemberSet, teamPeople, projectRoleSave, projectRoleRightsSave, projectChoiceSave, projectOrgsSave
- `proposals`: proposalsRead, proposalLook, proposalApply, proposalDiscard
- `rules`: rulesList, ruleSave, ruleSwitch, ruleRemove, ruleRuns, ruleTry
- `shown`: projectShown, projectShow, projectUnshow, projectShownPreview
- `sprints`: sprintsList, sprintRead, sprintSave, sprintStart, sprintEnd, sprintRemove, sprintRetro
- `time`: timeOf, timeAdd, timeChange, timeRemove, timeDecide, myTime
- `versions`: versionRoadmap, versionRead, versionNotesDraft, versionWrite, versionDelete
- `work-graph`: workAround
- `work-hooks`: hooksList, hookSave, hookSet, hookPing, hookDeliveries, hookAgain
- `work-notices`: noticeChoices, noticeChoicesSave
- `work-setup`: workSetup, workTypeSave, workFieldSave, workFormSave, projectTypeUse, flowSave, flowReview, flowDrop, flowPublish, flowBehind, flowMove, versionsList, versionSave, versionRemove
- `work-views`: workFind, workBoard, workCounts, workGroups, workOptions, workExport, workReport, workLeave, workViews, workViewSave, workViewRemove, workMany, workSteps, workDrop

**Assistant tools** (20): `read_work_calendar`, `set_work_calendar`, `set_project_member`, `read_project_schedule`, `read_workload`, `simulate_schedule_change`, `create_project`, `create_work_package`, `update_work_package`, `transition_work_package`, `comment_work_package`, `link_work_packages`, `link_project_document`, `log_work_time`, `propose_work_plan`, `list_projects`, `read_project`, `list_project_options`, `list_work_packages`, `read_work_package`

**Background work** (8): work-rules-dates, work-hooks, work-imports, work-mail, work-dates, sweeps of packages, absences, proposals and files (inside the pass of the chat today), sprint days (inside the pass of the chat today), work graph (inside graph-sync)

**Notices** (16): `project`, `work-assigned`, `work-state`, `work-approval`, `work-planned`, `work-approved`, `work-rejected`, `work-dates`, `work-due`, `work-due-many`, `work-late`, `work-late-many`, `work-blocked`, `work-free`, `work-rule`, `work-rule-paused`

**Permissions** (5): `projects.use`, `projects.create`, `projects.admin`, `resources.view`, `resources.manage`

**Tables** (61): `project`, `project_baseline`, `project_baseline_dependency`, `project_baseline_item`, `project_chat`, `project_code`, `project_member`, `project_org_enabled`, `project_role`, `project_role_type`, `project_shown`, `project_sprint`, `project_sprint_day`, `project_type`, `project_version`, `work_alias`, `work_approval`, `work_approval_vote`, `work_calendar`, `work_calendar_exception`, `work_change`, `work_choice`, `work_code`, `work_comment`, `work_comment_item`, `work_dependency`, `work_document`, `work_elsewhere`, `work_event`, `work_field`, `work_file`, `work_finding`, `work_finding_source`, `work_flow`, `work_flow_version`, `work_graph_queue`, `work_graph_state`, `work_hook`, `work_hook_delivery`, `work_import`, `work_import_item`, `work_import_row`, `work_mail`, `work_notice_choice`, `work_package`, `work_person`, `work_proposal`, `work_relation`, `work_repo`, `work_repo_delivery`, `work_rule`, `work_rule_run`, `work_rule_version`, `work_team`, `work_team_member`, `work_time_change`, `work_time_entry`, `work_told`, `work_type`, `work_type_field`, `work_view`

## mesa

**Routes** (3): `desk/$slug.tsx`, `desk/c/$token.tsx`, `desk/t/$token.tsx`

**Server functions** (15)

- `desk-portal`: portalOpen, portalAsk, portalPending, portalConfirm, portalTicket, portalAnswer, portalRate
- `desk`: deskQueues, deskTickets, deskQueueSave, deskSlaSave, deskQueueSwitch, deskTicketOpen, deskTicket, deskRequesterErase

**Background work** (3): desk, desk-clocks, desk:<queue>

**Tables** (8): `desk_clock`, `desk_confirm`, `desk_mail`, `desk_queue`, `desk_requester`, `desk_sla`, `desk_state`, `desk_ticket`

## git

**Routes** (1): `api/git/hook/$id.ts`

**Server functions** (5)

- `git`: gitLinkState, gitLinkedPortfolios, saveGitLink, syncGitNow, removeGitLink

**Background work** (1): git-sync

**Permissions** (1): `git.sync`

**Tables** (2): `git_link`, `git_link_file`

## api

**Routes** (5): `api/v1/me.ts`, `api/v1/notes.$id.file.ts`, `api/v1/notes.$id.ts`, `api/v1/notes.ts`, `api/v1/portfolios.ts`

**Permissions** (1): `api.use`

## asistentes

**Routes** (1): `api/mcp.ts`

## webdav

**Routes** (2): `dav/$.ts`, `dav/index.ts`

## federacion

**Routes** (11): `api/federation/calendar.ts`, `api/federation/mcp.ts`, `api/federation/news.ts`, `api/federation/search-worker.ts`, `api/federation/search.ts`, `api/federation/v1.$action.ts`, `api/federation/work.ts`, `federation/go.tsx`, `federation/in.tsx`, `federation/open.tsx`, `federation/to.tsx`

**Server functions** (60)

- `agent-keys`: myAgentKeys, makeAgentKey, revokeAgentKey
- `federation`: federationSection, renameInstance, hubState, askNode, askProjectsEverywhere, commandNode, cancelCommand, operatorCandidates, saveOperator, nodeHistory, saveKeptDays, saveReleases, inviteNode, cancelInvite, decideNode, publishPolicy, deletePolicy, assignPolicy, decideException, nodeState, hideShownProject, introduceInstances, turnPeople, savePeer, decideGuest, orgCandidates, decideReceived, changePlan, decideRule, askException, readCode, joinHub, saveDelegated, pauseLink, leaveHub, newRecoveryCode, keepRecoveryCode, recoverHub, markRestored, rotateKey
- `visits`: guestHomes, travelTo, travel, placesToSearch, placesToCite, searchPass, placesToHear, hearFrom, placesToLook, lookAt, sharedFromOutside, openFromOutside, hideFromOutside, stopFromOutside, openOffered, myTravels, endMyTravel

**Background work** (4): node loop, hub loop, polling, releases

**Notices** (6): `federation`, `update-new`, `update-soon`, `update-now`, `invite`, `joined`

**Permissions** (1): `federation.share`

**Tables** (33): `federation_agent_key`, `federation_alert`, `federation_calendar_view`, `federation_card`, `federation_delegation`, `federation_event`, `federation_guest`, `federation_inbox`, `federation_introduction`, `federation_invitation`, `federation_invite`, `federation_key`, `federation_letter`, `federation_link`, `federation_listen`, `federation_metric`, `federation_node`, `federation_nonce`, `federation_offer`, `federation_operation`, `federation_operator`, `federation_peer`, `federation_policy`, `federation_policy_assignment`, `federation_policy_received`, `federation_policy_version`, `federation_post`, `federation_remote_reference`, `federation_remote_stop`, `federation_self`, `federation_status`, `federation_subject`, `federation_update`
