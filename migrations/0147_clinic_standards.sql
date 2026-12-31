-- The codes of the catalogues of Salud are those that HL7 FHIR R4 says (domain/clinic-standards.ts).
-- What a patient has is the id of a line, so nothing of them changes.

-- For a standard two lines may be the same, as living together and doing so by law.
drop index if exists clinic_catalog_code;
create unique index if not exists clinic_catalog_code on clinic_catalog (org_id, kind, lower(code))
  where kind not in ('document', 'relation', 'civil', 'religion', 'nationality', 'language', 'place',
    'visit', 'country');

-- Only where the code is still the one it began with: one that somebody wrote is theirs.
update clinic_catalog c set code = n.code from (values
  ('civil', 'civil-01', '01', 'S'), ('civil', 'civil-02', '02', 'M'), ('civil', 'civil-03', '03', 'D'),
  ('civil', 'civil-04', '04', 'W'), ('civil', 'civil-05', '05', 'T'), ('civil', 'civil-06', '06', 'T'),
  ('civil', 'civil-07', '07', 'UNK'), ('nationality', 'nationality-01', '01', 'EC'), ('nationality', 'nationality-02', '02', 'CO'),
  ('nationality', 'nationality-03', '03', 'PE'), ('nationality', 'nationality-04', '04', 'CU'), ('nationality', 'nationality-05', '05', 'VE'),
  ('nationality', 'nationality-06', '06', 'AF'), ('nationality', 'nationality-07', '07', 'DE'), ('nationality', 'nationality-09', '09', 'AR'),
  ('nationality', 'nationality-10', '10', 'AU'), ('nationality', 'nationality-11', '11', 'BE'), ('nationality', 'nationality-12', '12', 'BO'),
  ('nationality', 'nationality-13', '13', 'BR'), ('nationality', 'nationality-14', '14', 'KH'), ('nationality', 'nationality-15', '15', 'CA'),
  ('nationality', 'nationality-16', '16', 'CL'), ('nationality', 'nationality-17', '17', 'CN'), ('nationality', 'nationality-19', '19', 'CR'),
  ('nationality', 'nationality-20', '20', 'DK'), ('nationality', 'nationality-21', '21', 'DO'), ('nationality', 'nationality-22', '22', 'EG'),
  ('nationality', 'nationality-23', '23', 'ES'), ('nationality', 'nationality-24', '24', 'US'), ('nationality', 'nationality-25', '25', 'EE'),
  ('nationality', 'nationality-26', '26', 'ET'), ('nationality', 'nationality-27', '27', 'PH'), ('nationality', 'nationality-28', '28', 'FI'),
  ('nationality', 'nationality-29', '29', 'FR'), ('nationality', 'nationality-30', '30', 'GB'), ('nationality', 'nationality-31', '31', 'GR'),
  ('nationality', 'nationality-32', '32', 'GT'), ('nationality', 'nationality-33', '33', 'HT'), ('nationality', 'nationality-34', '34', 'NL'),
  ('nationality', 'nationality-35', '35', 'HN'), ('nationality', 'nationality-36', '36', 'ID'), ('nationality', 'nationality-37', '37', 'GB'),
  ('nationality', 'nationality-38', '38', 'IE'), ('nationality', 'nationality-39', '39', 'IL'), ('nationality', 'nationality-40', '40', 'IT'),
  ('nationality', 'nationality-41', '41', 'JP'), ('nationality', 'nationality-42', '42', 'JO'), ('nationality', 'nationality-43', '43', 'LA'),
  ('nationality', 'nationality-44', '44', 'LV'), ('nationality', 'nationality-45', '45', 'MY'), ('nationality', 'nationality-46', '46', 'MA'),
  ('nationality', 'nationality-47', '47', 'MX'), ('nationality', 'nationality-48', '48', 'NI'), ('nationality', 'nationality-49', '49', 'NO'),
  ('nationality', 'nationality-50', '50', 'PR'), ('nationality', 'nationality-51', '51', 'RO'), ('nationality', 'nationality-52', '52', 'RU'),
  ('nationality', 'nationality-53', '53', 'SV'), ('nationality', 'nationality-54', '54', 'SE'), ('nationality', 'nationality-55', '55', 'CH'),
  ('nationality', 'nationality-56', '56', 'TH'), ('nationality', 'nationality-57', '57', 'TW'), ('nationality', 'nationality-58', '58', 'TR'),
  ('nationality', 'nationality-59', '59', 'UA'), ('nationality', 'nationality-60', '60', 'UY'), ('nationality', 'nationality-61', '61', 'VN'),
  ('nationality', 'nationality-62', '62', 'OTH'), ('language', 'language-01', '01', 'es'), ('language', 'language-02', '02', 'es-EC'),
  ('language', 'language-03', '03', 'es-AR'), ('language', 'language-04', '04', 'es-ES'), ('language', 'language-05', '05', 'es-UY'),
  ('language', 'language-06', '06', 'qu-EC'), ('language', 'language-07', '07', 'jiv'), ('language', 'language-08', '08', 'ecs'),
  ('language', 'language-09', '09', 'en'), ('language', 'language-10', '10', 'en-US'), ('language', 'language-11', '11', 'en-GB'),
  ('language', 'language-12', '12', 'en-CA'), ('language', 'language-13', '13', 'en-AU'), ('language', 'language-14', '14', 'en-IN'),
  ('language', 'language-15', '15', 'en-NZ'), ('language', 'language-16', '16', 'en-SG'), ('language', 'language-17', '17', 'de'),
  ('language', 'language-18', '18', 'de-AT'), ('language', 'language-19', '19', 'de-CH'), ('language', 'language-20', '20', 'ar'),
  ('language', 'language-21', '21', 'bn'), ('language', 'language-22', '22', 'bs'), ('language', 'language-23', '23', 'bg'),
  ('language', 'language-24', '24', 'cs'), ('language', 'language-25', '25', 'zh'), ('language', 'language-26', '26', 'zh-HK'),
  ('language', 'language-27', '27', 'zh-SG'), ('language', 'language-28', '28', 'zh-TW'), ('language', 'language-29', '29', 'ko'),
  ('language', 'language-30', '30', 'hr'), ('language', 'language-31', '31', 'da'), ('language', 'language-32', '32', 'sk'),
  ('language', 'language-33', '33', 'sl'), ('language', 'language-34', '34', 'et'), ('language', 'language-35', '35', 'fi'),
  ('language', 'language-36', '36', 'fr'), ('language', 'language-37', '37', 'fr-BE'), ('language', 'language-38', '38', 'fr-CA'),
  ('language', 'language-39', '39', 'fr-CH'), ('language', 'language-40', '40', 'fy'), ('language', 'language-41', '41', 'el'),
  ('language', 'language-42', '42', 'hi'), ('language', 'language-43', '43', 'is'), ('language', 'language-44', '44', 'it'),
  ('language', 'language-45', '45', 'it-CH'), ('language', 'language-46', '46', 'ja'), ('language', 'language-47', '47', 'lv'),
  ('language', 'language-48', '48', 'lt'), ('language', 'language-49', '49', 'nl'), ('language', 'language-50', '50', 'nl-BE'),
  ('language', 'language-51', '51', 'no'), ('language', 'language-52', '52', 'pa'), ('language', 'language-53', '53', 'pl'),
  ('language', 'language-54', '54', 'pt'), ('language', 'language-55', '55', 'pt-BR'), ('language', 'language-56', '56', 'ro'),
  ('language', 'language-57', '57', 'ru'), ('language', 'language-58', '58', 'sr'), ('language', 'language-59', '59', 'sv'),
  ('language', 'language-60', '60', 'te'), ('place', 'place-01', '01', 'PTRES'), ('place', 'place-02', '02', 'COMM'),
  ('place', 'place-03', '03', 'SCHOOL'), ('place', 'place-04', '04', 'WORK'), ('place', 'place-08', '08', 'VR'),
  ('place', 'place-09', '09', 'OTH'), ('religion', 'religion-02', '02', '1041'), ('religion', 'religion-03', '03', '1001'),
  ('religion', 'religion-04', '04', '1004'), ('religion', 'religion-05', '05', '1005'), ('religion', 'religion-06', '06', '1006'),
  ('religion', 'religion-07', '07', '1061'), ('religion', 'religion-08', '08', '1007'), ('religion', 'religion-09', '09', '1008'),
  ('religion', 'religion-10', '10', '1009'), ('religion', 'religion-11', '11', '1010'), ('religion', 'religion-12', '12', '1029'),
  ('religion', 'religion-13', '13', '1051'), ('religion', 'religion-14', '14', '1054'), ('religion', 'religion-15', '15', '1059'),
  ('religion', 'religion-16', '16', '1011'), ('religion', 'religion-17', '17', '1012'), ('religion', 'religion-18', '18', '1044'),
  ('religion', 'religion-19', '19', '1063'), ('religion', 'religion-20', '20', '1043'), ('religion', 'religion-21', '21', '1014'),
  ('religion', 'religion-22', '22', '1066'), ('religion', 'religion-23', '23', '1013'), ('religion', 'religion-24', '24', '1071'),
  ('religion', 'religion-25', '25', '1017'), ('religion', 'religion-27', '27', '1067'), ('religion', 'religion-28', '28', '1080'),
  ('religion', 'religion-29', '29', '1069'), ('religion', 'religion-30', '30', '1048'), ('religion', 'religion-31', '31', '1072'),
  ('religion', 'religion-32', '32', '1019'), ('religion', 'religion-33', '33', '1062'), ('religion', 'religion-34', '34', '1020'),
  ('religion', 'religion-35', '35', '1021'), ('religion', 'religion-36', '36', '1064'), ('religion', 'religion-37', '37', '1065'),
  ('religion', 'religion-38', '38', '1082'), ('religion', 'religion-39', '39', '1022'), ('religion', 'religion-40', '40', '1023'),
  ('religion', 'religion-41', '41', '1045'), ('religion', 'religion-42', '42', '1049'), ('religion', 'religion-43', '43', '1024'),
  ('religion', 'religion-44', '44', '1026'), ('religion', 'religion-45', '45', '1031'), ('religion', 'religion-46', '46', '1028'),
  ('religion', 'religion-47', '47', '1073'), ('religion', 'religion-48', '48', '1032'), ('religion', 'religion-49', '49', '1074'),
  ('religion', 'religion-50', '50', '1075'), ('religion', 'religion-51', '51', '1033'), ('religion', 'religion-52', '52', '1035'),
  ('religion', 'religion-53', '53', '1036'), ('religion', 'religion-54', '54', '1068'), ('religion', 'religion-55', '55', '1070'),
  ('religion', 'religion-56', '56', '1037'), ('religion', 'religion-57', '57', '1038'), ('religion', 'religion-58', '58', '1076'),
  ('religion', 'religion-59', '59', '1077'), ('religion', 'religion-60', '60', '1078'), ('religion', 'religion-61', '61', '1079'),
  ('religion', 'religion-62', '62', '1002'), ('religion', 'religion-63', '63', '1003'), ('religion', 'religion-64', '64', '1027'),
  ('religion', 'religion-65', '65', '1042'), ('religion', 'religion-66', '66', '1047'), ('religion', 'religion-67', '67', '1046'),
  ('religion', 'religion-68', '68', '1050'), ('religion', 'religion-69', '69', '1025'), ('religion', 'religion-70', '70', '1081'),
  ('religion', 'religion-71', '71', '1055'), ('religion', 'religion-72', '72', '1056'), ('religion', 'religion-73', '73', '1057'),
  ('religion', 'religion-74', '74', '1058'), ('religion', 'religion-75', '75', '1060'), ('religion', 'religion-76', '76', 'OTH'),
  ('document', 'national', 'CED', 'NI'), ('document', 'passport', 'PAS', 'PPN'), ('document', 'visa', 'VIS', 'VS'),
  ('document', 'other', 'OTR', 'U'), ('visit', 'first', 'PRI', 'ROUTINE'), ('visit', 'follow-up', 'SUB', 'FOLLOWUP'),
  ('relation', 'mother', 'MAD', 'MTH'), ('relation', 'father', 'PAD', 'FTH'), ('relation', 'partner', 'PAR', 'SIGOTHR'),
  ('relation', 'child', 'HIJ', 'CHILD'), ('relation', 'sibling', 'HER', 'SIB'), ('relation', 'guardian', 'TUT', 'GUARD'),
  ('relation', 'grandparent', 'ABU', 'GRPRN'), ('relation', 'cousin', 'PRI', 'COUSN'), ('relation', 'stepfather', 'PDR', 'STPFTH'),
  ('relation', 'stepmother', 'MDR', 'STPMTH'), ('relation', 'relative', 'FAM', 'FAMMEMB'), ('relation', 'carer', 'CUI', 'CAREGIVER'),
  ('relation', 'none', 'NOF', 'O'),
  ('document', 'national', 'DN', 'NI')
) n (kind, id, had, code)
where c.kind = n.kind and c.id = n.id and c.code = n.had;

insert into clinic_catalog (org_id, id, kind, code, name, created_at)
select had.org_id, n.id, 'relation', n.code, n.name, had.at from (values
  ('spouse', 'SPS', 'Cónyuge'),
  ('uncle-only', 'UNCLE', 'Tío'),
  ('aunt', 'AUNT', 'Tía'),
  ('friend', 'FRND', 'Amigo o amiga'),
  ('neighbour', 'NBOR', 'Vecino o vecina')
) n (id, code, name)
cross join (select org_id, min(created_at) as at from clinic_catalog where kind = 'relation'
  group by org_id) had
on conflict do nothing;
-- There is no code for either of the two: it is still said of whoever has it, and not offered.
update clinic_catalog c set code = 'EXT', active = false
where kind = 'relation' and id = 'uncle' and code = 'TIO'
  and (select count(*) from clinic_catalog o where o.org_id = c.org_id and o.kind = c.kind
    and lower(o.name) in ('tío', 'tía') and o.active) = 2;
