-- More catalogues of a patient. Which there are is said by domain/clinic-agenda.ts.
alter table clinic_catalog drop constraint if exists clinic_catalog_kind_check;
-- Of a canton its province, and of a parish its canton: two of them may be called the same.
alter table clinic_catalog add column if not exists parent_id text not null default '';
drop index if exists clinic_catalog_name;
create unique index clinic_catalog_name on clinic_catalog (org_id, kind, parent_id, lower(name));

-- What a patient must say in an institution, by the names of domain/clinic-fields.ts. It is looked
-- at when somebody saves them: the data are sealed, so no column depends on it, and changing it
-- leaves every patient there is as they are.
alter table clinic_institution add column if not exists required_fields text not null default '[]';

-- Whoever already had these two gets what is new in them.
update clinic_catalog c set name = 'Cédula de identidad', code = 'CED'
  where kind = 'document' and id = 'national' and name = 'Documento nacional' and code = 'DN'
    and not exists (select 1 from clinic_catalog o where o.org_id = c.org_id and o.kind = c.kind
      and o.id <> c.id and (lower(o.name) = 'cédula de identidad' or lower(o.code) = 'ced'));
insert into clinic_catalog (org_id, id, kind, code, name, created_at)
select had.org_id, n.id, n.kind, n.code, n.name, had.at from (values
  ('visa', 'document', 'VIS', 'Visa'), ('refugee', 'document', 'REF', 'Carné de refugiado'),
  ('grandparent', 'relation', 'ABU', 'Abuelo o abuela'), ('uncle', 'relation', 'TIO', 'Tío o tía'),
  ('cousin', 'relation', 'PRI', 'Primo o prima'), ('stepfather', 'relation', 'PDR', 'Padrastro'),
  ('stepmother', 'relation', 'MDR', 'Madrastra'), ('relative', 'relation', 'FAM', 'Pariente'),
  ('carer', 'relation', 'CUI', 'Cuidador o cuidadora'), ('none', 'relation', 'NOF', 'No familiar')
) n (id, kind, code, name)
join (select org_id, kind, min(created_at) as at from clinic_catalog group by org_id, kind) had
  on had.kind = n.kind
on conflict do nothing;
