import type { Sql } from "@/lib/db";
import { getBlob } from "./blobs";
import { classesOf } from "./classification";
import { ALL, planExport } from "./export";
import { fileToOpen } from "./projects/files";
import { VaultError } from "./vault";
import { safeName, uniqueName, ZIP_LIMIT, ZIP_MAX_ENTRIES, type ZipEntry } from "./zip";

/**
 * Everything Grafito keeps about a person, for them to take: one JSON file per subject, their
 * documents, trash and versions, and their mail. docs/PRIVACY.md lists what each table holds.
 * Columns are named one by one: passwords, tokens and keys are never among them, nor other
 * people's data beyond what they did here with this person.
 */

/** What the person's role lets them take out of the vault. The rest of their data is theirs. */
export type Allow = { notes: boolean; files: boolean };

type Subject = { file: string; query: string };

/** `$1` is the person. */
const SUBJECTS: Subject[] = [
  {
    file: "cuenta",
    query: `select u.id, u.name, u.email, u."createdAt", u."updatedAt", p.contact_email, p.locale,
        p.first_login_at, p.last_seen_at, p.notify_changes, p.theme, p.design, r.role_id, r.login_name,
        (select json_agg(a."providerId") from account a where a."userId" = u.id) as sign_in_methods
      from "user" u left join app_profile p on p.user_id = u.id
        left join app_user_role r on r.user_id = u.id where u.id = $1`,
  },
  {
    file: "sesiones",
    query: `select "createdAt", "updatedAt", "expiresAt", "ipAddress", "userAgent" from session
      where "userId" = $1 order by "createdAt"`,
  },
  {
    file: "tokens",
    query: `select name, prefix, created_at, last_used_at, expires_at, read_only, surfaces
      from api_token where user_id = $1 order by created_at`,
  },
  {
    file: "organizaciones",
    query: `select o.id, o.name from app_org_member m join app_org o on o.id = m.org_id
      where m.user_id = $1 order by o.name`,
  },
  {
    file: "carpetas",
    query: `select p.id, p.name, p.parent_id, p.color, p.deleted, c.level as classification
      from vault_portfolio p left join folder_class c on c.owner_id = p.user_id and c.portfolio_id = p.id
      where p.user_id = $1 order by p.name`,
  },
  {
    file: "documentos",
    query: `select id, title, kind, portfolio_id, file_name, file_mime, file_size, pinned, created_at,
        updated_at, created_by, updated_by, deleted from vault_doc where user_id = $1 order by title`,
  },
  {
    file: "compartido-por-ti",
    query: `select s.kind, s.target_id, s.title, s.visibility, s.access, s.updated_at,
        (select json_agg(json_build_object('name', u.name, 'access', g.access, 'granted_at', g.granted_at,
          'expires_at', g.expires_at)) from share_grant g join "user" u on u.id = g.user_id
          where g.share_id = s.id) as people
      from share_item s where s.owner_id = $1 order by s.title`,
  },
  {
    file: "compartido-contigo",
    query: `select s.kind, s.title, u.name as owner, coalesce(g.access, s.access) as access, g.granted_at,
        g.expires_at
      from share_grant g join share_item s on s.id = g.share_id join "user" u on u.id = s.owner_id
      where g.user_id = $1 order by s.title`,
  },
  {
    file: "comentarios",
    query: `select doc_id, body, created_at from doc_comment where author_id = $1 order by created_at`,
  },
  {
    file: "firmas",
    query: `select doc_id, signer_name, status, requested_by_name, requested_at, decided_at, note, page
      from doc_signature where signer_id = $1 order by requested_at`,
  },
  {
    file: "actividad",
    query: `select at, action, outcome, area, target, detail, ip from audit_event
      where actor_id = $1 order by at`,
  },
  {
    file: "aperturas",
    query: `select channel, share_id, form_doc_id, at from access_event where actor_id = $1 order by at`,
  },
  {
    file: "inventario",
    query: `select o.name as organization, i.code, i.name, m.kind, m.quantity, m.reason, m.created_at
      from stock_move m join stock_item i on i.id = m.item_id join app_org o on o.id = m.org_id
      where m.actor_id = $1 order by m.seq`,
  },
  {
    // What they did, and never of which patient.
    file: "salud",
    query: `select o.name as organization, a.action, a.shown, a.at
      from clinic_access a join app_org o on o.id = a.org_id where a.actor_id = $1 order by a.seq`,
  },
  {
    file: "git",
    query: `select provider, base_url, repo, branch, folder, direction, last_sync_at, created_at
      from git_link where user_id = $1 order by repo`,
  },
  {
    file: "correo/cuentas",
    query: `select id, provider, email, display_name, username, host, port, smtp_host, smtp_port,
        signature, history_days, mcp_access, caldav_url, last_sync_at, created_at
      from mail_account where user_id = $1 order by email`,
  },
  {
    file: "correo/carpetas",
    query: `select id, account_id, path, special_use, message_count from mail_folder
      where user_id = $1 and not removed order by path`,
  },
  {
    file: "correo/contactos",
    query: `select address, name, uses, last_at from mail_contact where user_id = $1 order by address`,
  },
  {
    file: "correo/calendarios",
    query: `select account_id, name, color, writable from mail_calendar where user_id = $1 order by name`,
  },
  {
    file: "correo/programados",
    query: `select account_id, subject, recipients, send_at, state, error, created_at
      from mail_scheduled where user_id = $1 order by send_at`,
  },
  {
    file: "calendario/calendarios",
    query: `select c.id, c.name, c.color, c.created_at,
        (select json_agg(json_build_object('name', u.name, 'access', g.access))
          from calendar_user_grant g join "user" u on u.id = g.user_id where g.calendar_id = c.id) as people,
        (select json_agg(json_build_object('name', o.name, 'access', g.access))
          from calendar_org_grant g join app_org o on o.id = g.org_id where g.calendar_id = c.id) as organizations
      from calendar c where c.owner_id = $1 order by c.created_at`,
  },
  {
    file: "chat/conversaciones",
    query: `select c.id, c.kind, coalesce(nullif(c.name, ''), o.name,
          (select u.name from chat_member x join "user" u on u.id = x.user_id
            where x.conversation_id = c.id and c.kind = 'direct' and x.user_id <> $1 limit 1)) as name,
        m.role, m.muted, m.joined_at
      from chat_member m join chat_conversation c on c.id = m.conversation_id
        left join app_org o on o.id = c.org_id
      where m.user_id = $1 order by c.created_at`,
  },
  {
    file: "videollamadas",
    query: `select c.id, c.name, p.role, p.state, c.created_at, c.ended_at,
        (select json_agg(json_build_object('title', r.title, 'state', r.state, 'at', r.started_at))
          from call_recording r where r.call_id = c.id and r.user_id = $1) as recordings
      from call_person p join call_room c on c.id = p.call_id where p.user_id = $1 order by c.created_at`,
  },
  {
    file: "videollamadas-agendadas",
    query: `select c.name, c.description, c.start_at, c.end_at, c.host_id = $1 as host,
        (select p.answer from call_plan_person p where p.plan_id = c.id and p.user_id = $1) as answer,
        c.cancelled_at, c.created_at
      from call_plan c where c.host_id = $1 or exists (
        select 1 from call_plan_person p where p.plan_id = c.id and p.user_id = $1)
      order by c.start_at`,
  },
  {
    file: "proyectos/participa",
    query: `select c.code, p.name, r.name as role, m.added_at from project_member m
      join project p on p.id = m.project_id join project_role r on r.id = m.role_id
      join project_code c on c.project_id = p.id and c.current where m.user_id = $1 order by c.code`,
  },
  {
    file: "proyectos/equipos",
    query: `select t.name, o.name as organization, x.added_at from work_team_member x
      join work_team t on t.id = x.team_id join app_org o on o.id = t.org_id
      where x.user_id = $1 order by t.name`,
  },
  {
    // What they did, without what there was before, which others may have written.
    file: "proyectos/cambios",
    query: `select c.code, w.at, w.kind, (select coalesce(jsonb_agg(x.value - 'from'), '[]'::jsonb)
        from jsonb_array_elements(w.changes) x) as changes from work_change w
      join project_code c on c.project_id = w.project_id and c.current
      where w.actor_id = $1 order by w.id`,
  },
  {
    file: "proyectos/paquetes",
    query: `select c.code, w.number, w.title, w.author_id = $1 as author, w.assignee_id = $1 as assignee,
        w.responsible_id = $1 as responsible, w.created_at, w.closed_at,
        case when w.author_id = $1 then w.description end as description
      from work_package w join project_code c on c.project_id = w.project_id and c.current
      where $1 in (w.author_id, w.assignee_id, w.responsible_id) order by w.created_at`,
  },
  {
    file: "proyectos/comentarios",
    query: `select c.code, w.number, k.body, k.created_at, k.edited_at from work_comment k
      join work_package w on w.id = k.package_id
      join project_code c on c.project_id = w.project_id and c.current
      where k.author_id = $1 and k.deleted_at is null order by k.created_at`,
  },
  {
    file: "proyectos/votos",
    query: `select c.code, w.number, v.approves, v.note, v.at from work_approval_vote v
      join work_approval a on a.id = v.approval_id join work_package w on w.id = a.package_id
      join project_code c on c.project_id = w.project_id and c.current
      where v.user_id = $1 order by v.at`,
  },
  {
    file: "proyectos/horas",
    query: `select c.code, w.number, e.spent_on, e.minutes, e.kind, e.note, e.state, e.created_at,
        (select coalesce(jsonb_agg(jsonb_build_object('at', h.at, 'by', h.actor_name, 'kind', h.kind,
          'before', h.before) order by h.at, h.id), '[]'::jsonb)
          from work_time_change h where h.entry_id = e.id) as corrections
      from work_time_entry e join work_package w on w.id = e.package_id
      join project_code c on c.project_id = w.project_id and c.current
      where e.user_id = $1 order by e.spent_on, e.id`,
  },
  {
    file: "proyectos/calendario",
    query: `select c.week, c.reserved_percent, c.updated_at,
        (select coalesce(jsonb_agg(jsonb_build_object('from', x.from_date, 'to', x.to_date,
          'hours', x.hours) order by x.from_date, x.id), '[]'::jsonb)
          from work_calendar_exception x where x.calendar_id = c.id) as periods
      from work_calendar c where c.user_id = $1`,
  },
  {
    file: "proyectos/avisos",
    query: `select kind, bell, mail from work_notice_choice where user_id = $1 order by kind`,
  },
  {
    file: "otras-instancias",
    query: `select 'went to' as visit, coalesce(p.name, s.instance_id::text) as instance, s.sub::text as id,
        s.agreed_at as since, s.last_at, s.ended_at is not null as ended
      from federation_subject s left join federation_peer p on p.instance_id = s.instance_id
      where s.user_id = $1
      union all
      select 'came from', coalesce(p.name, g.instance_id::text), g.sub::text, g.created_at, g.until,
        g.state <> 'admitted'
      from federation_guest g left join federation_peer p on p.instance_id = g.instance_id
      where g.user_id = $1`,
  },
  {
    file: "compartido-entre-instancias",
    query: `select 'shared with you' as direction, coalesce(p.name, r.instance_id::text) as instance,
        r.title, r.shared_by as by, r.kind, r.created_at, r.opened_at, r.hidden, r.gone_at is not null as ended
      from federation_remote_reference r left join federation_peer p on p.instance_id = r.instance_id
      where r.user_id = $1
      union all
      select 'offered by you', coalesce(p.name, o.instance_id::text), s.title,
        coalesce(nullif(o.login, ''), g.name), s.kind, o.created_at, null, false,
        o.state in ('withdrawn', 'ended')
      from federation_offer o left join federation_peer p on p.instance_id = o.instance_id
      left join share_item s on s.id = o.share_id
      left join federation_guest g on g.id = o.guest_id
      where o.sent_by = $1
      union all
      select 'invited by you', coalesce(p.name, i.instance_id::text), '',
        coalesce(nullif(i.login, ''), g.name),
        case when i.calendar_id is null then 'chat' else 'calendar' end, i.created_at, null, false,
        i.state in ('withdrawn', 'ended')
      from federation_invitation i left join federation_peer p on p.instance_id = i.instance_id
      left join federation_guest g on g.id = i.guest_id
      where i.sent_by = $1
      union all
      select 'you hear from', coalesce(p.name, l.instance_id::text), '', '', 'notices',
        l.created_at, null, false, false
      from federation_listen l left join federation_peer p on p.instance_id = l.instance_id
      where l.user_id = $1
      union all
      select 'you see the calendars of', coalesce(p.name, v.instance_id::text), '', '', 'calendar',
        v.created_at, null, false, false
      from federation_calendar_view v left join federation_peer p on p.instance_id = v.instance_id
      where v.user_id = $1`,
  },
  {
    file: "claves-de-asistentes",
    query: `select k.name, k.prefix, k.created_at, k.expires_at, k.last_used_at
      from federation_agent_key k join federation_guest g on g.id = k.guest_id
      where g.user_id = $1 order by k.created_at`,
  },
  {
    file: "notificaciones",
    query: `select kind, actor_name, title, created_at, read_at from notice
      where user_id = $1 order by created_at`,
  },
];

/** Too many, or too big, to read at once: pages by id, one JSON object per line. */
const LONG: Subject[] = [
  {
    // What they wrote; what others wrote to them is theirs.
    file: "chat/mensajes",
    query: `select id, conversation_id, seq, reply_to, epoch,
        case when epoch is null then body else '(cifrado de punto a punto)' end as body, extras, created_at, edited_at from chat_message
      where author_id = $1 and id > $2 and kind = 'text' and not deleted order by id limit 500`,
  },
  {
    file: "chat/reacciones",
    query: `select * from (
        select conversation_id || '/' || seq || '/' || emoji as id, emoji, created_at from chat_reaction
        where user_id = $1) r
      where id > $2 order by id limit 500`,
  },
  {
    // What is in their calendars, and what they wrote in others'.
    file: "calendario/eventos",
    query: `select e.id, c.name as calendar, e.kind, e.title, e.description, e.location, e.all_day, e.start_at,
        e.end_at, e.start_date, e.end_date, e.time_zone, e.rule, e.excluded, e.done_at, e.alert_minutes,
        e.alert_mail, e.created_by_name, e.created_at, e.updated_at
      from calendar_event e join calendar c on c.id = e.calendar_id
      where e.id in (
        select id from (
          (select v.id from calendar_event v join calendar m on m.id = v.calendar_id
            where m.owner_id = $1 and v.id > $2 order by v.id limit 500)
          union
          (select v.id from calendar_event v where v.created_by = $1 and v.id > $2 order by v.id limit 500)
        ) mine order by id limit 500)
      order by e.id`,
  },
  {
    file: "correo/mensajes",
    query: `select id, account_id, thread_id, subject, from_name, from_address, to_json, cc_json, bcc_json,
        sent_at, received_at, body_text, body_html from mail_message
      where user_id = $1 and id > $2 order by id limit 100`,
  },
  {
    file: "tablas",
    query: `select doc_id || '/' || id as id, cells, created_at, updated_at, updated_by from data_row
      where owner_id = $1 and doc_id || '/' || id > $2 and not deleted
      order by doc_id || '/' || id limit 1000`,
  },
];

const encode = (text: string) => new TextEncoder().encode(text);

function lines(sql: Sql, query: string, userId: string): ReadableStream<Uint8Array> {
  let after = "";
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const rows = await sql.query<{ id: string }>(query, [userId, after]);
      if (!rows.length) return controller.close();
      after = String(rows.at(-1)!.id);
      controller.enqueue(encode(rows.map((row) => `${JSON.stringify(row)}\n`).join("")));
    },
  });
}

type Stored = { name: string; folder: string; key: string | null; text: string; size: unknown };

export async function planPersonalData(
  sql: Sql,
  userId: string,
  allow: Allow,
): Promise<ZipEntry[]> {
  const now = Date.now();
  const entries: ZipEntry[] = [
    ...SUBJECTS.map(({ file, query }) => ({
      path: `datos/${file}.json`,
      modified: now,
      read: async () => encode(JSON.stringify(await sql.query(query, [userId]), null, 2)),
    })),
    ...LONG.map(({ file, query }) => ({
      path: `datos/${file}.jsonl`,
      modified: now,
      read: async () => lines(sql, query, userId),
    })),
  ];

  const vault = await planExport(sql, userId, ALL, allow);
  for (const entry of vault.entries) entries.push({ ...entry, path: `documentos/${entry.path}` });

  // The same limits as any download: the role's, and the classification of each folder.
  const classes = await classesOf(sql, userId);
  const stored = await sql<Stored & { kind: string; portfolio_id: string | null; at: unknown }>`
    select 'papelera' as folder, kind, portfolio_id, coalesce(file_name, title || '.md') as name,
      file_key as key, case when kind = 'markdown' then content else '' end as text, file_size as size,
      updated_at as at
    from vault_doc where user_id = ${userId} and deleted and deleted_at is not null
    union all
    select 'versiones', d.kind, d.portfolio_id, coalesce(d.file_name, v.title || '.md'), v.file_key,
      case when d.kind = 'markdown' then v.content else '' end, v.file_size, d.updated_at
    from vault_doc_version v join vault_doc d on d.user_id = v.user_id and d.id = v.doc_id
    where v.user_id = ${userId}
  `;
  let total = vault.total;
  const names = new Set<string>();
  for (const item of stored) {
    if (item.kind === "markdown" ? !allow.notes : !allow.files || !item.key) continue;
    if (!classes.allows(item.portfolio_id, "download")) continue;
    total += Number(item.size ?? item.text.length);
    entries.push({
      path: uniqueName(`${item.folder}/${safeName(item.name, "archivo")}`, names),
      modified: Number(item.at) || now,
      read: async () =>
        item.key ? ((await getBlob(sql, item.key))?.body ?? null) : encode(item.text),
    });
  }
  const attachments = await sql<{ filename: string; storage_key: string; size: unknown }>`
    select filename, storage_key, size from mail_attachment
    where user_id = ${userId} and storage_key is not null order by id
  `;
  for (const item of attachments) {
    total += Number(item.size ?? 0);
    entries.push({
      path: uniqueName(`datos/correo/adjuntos/${safeName(item.filename, "adjunto")}`, names),
      modified: now,
      read: async () => (await getBlob(sql, item.storage_key))?.body ?? null,
    });
  }
  const sent = await sql<{ name: string; storage_key: string; size: unknown }>`
    select name, storage_key, size from chat_file
    where uploader_id = ${userId} and message_id is not null order by id
  `;
  for (const item of sent) {
    total += Number(item.size ?? 0);
    entries.push({
      path: uniqueName(`datos/chat/adjuntos/${safeName(item.name, "adjunto")}`, names),
      modified: now,
      read: async () => (await getBlob(sql, item.storage_key))?.body ?? null,
    });
  }
  const put = await sql<{ id: string; name: string; storage_key: string; size: unknown }>`
    select id, name, storage_key, size from work_file
    where uploader_id = ${userId} and package_id is not null order by id
  `;
  for (const item of put) {
    // As when it is opened: they still see its package, and its classification lets it out.
    if (!(await fileToOpen(sql, userId, item.id))?.download) continue;
    total += Number(item.size ?? 0);
    entries.push({
      path: uniqueName(`datos/proyectos/archivos/${safeName(item.name, "archivo")}`, names),
      modified: now,
      read: async () => (await getBlob(sql, item.storage_key))?.body ?? null,
    });
  }
  if (entries.length > ZIP_MAX_ENTRIES || total > ZIP_LIMIT * 0.98)
    throw new VaultError(
      "Es demasiado grande para un solo .zip (más de 4 GB o de 65.535 documentos).",
      413,
    );
  return entries;
}
