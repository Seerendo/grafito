import type { CatalogKind } from "./clinic-agenda.ts";

/**
 * What the codes of a catalogue mean for other systems: those that HL7 FHIR R4 (4.0.1) says for
 * each of them, read in hl7.org/fhir/R4 with the names they have there. What none of them says
 * keeps a code of its own, and is never passed off as the nearest one.
 */
export type Standard = {
  code: string;
  /** As they call it, in English. */
  name: string;
  /** Its URI in FHIR, and what it is called for short. */
  system: string;
  label: string;
};

const listOf = (path: string, text: string): Standard[] =>
  text.split("|").map((line) => {
    const at = line.indexOf(" ");
    return {
      code: line.slice(0, at),
      name: line.slice(at + 1),
      system: `http://terminology.hl7.org/CodeSystem/${path}`,
      label: `HL7 ${path}`,
    };
  });

const UNSAID = listOf(
  "v3-NullFlavor",
  "UNK unknown|OTH other|ASKU asked but unknown|NASK not asked",
);

/** Of table 0203, those that are of a person. */
const PAPERS = listOf(
  "v2-0203",
  "ANON Anonymous identifier|BCT Birth Certificate|BR Birth registry number|CZ Citizenship Card|DC Death Certificate ID|DL Driver's license number|DP Diplomatic Passport|EI Employee number|HC Health Card Number|IND Indigenous/Aboriginal|JHN Jurisdictional health number (Canada)|LN License number|MB Member Number|MCT Marriage Certificate|MD Medical License number|MI Military ID number|MR Medical record number|NCT Naturalization Certificate|NI National unique individual identifier|NII National Insurance Organization Identifier|PCN Penitentiary/correctional institution Number|PEN Pension Number|PI Patient internal identifier|PPN Passport number|PRC Permanent Resident Card Number|PT Patient external identifier|RN Registered Nurse Number|SB Social Beneficiary Identifier|SN Subscriber Number|SP Study Permit|SS Social Security number|TAX Tax ID number|TPR Temporary Permanent Resident (Canada)|U Unspecified identifier|VP Visitor Permit|VS VISA|WP Work Permit|XX Organization identifier",
);
const RELATIONS = [
  ...listOf(
    "v3-RoleCode",
    "FAMMEMB family member|CHILD child|CHLDADOPT adopted child|DAUADOPT adopted daughter|SONADOPT adopted son|CHLDFOST foster child|DAUFOST foster daughter|SONFOST foster son|DAUC daughter|DAU natural daughter|STPDAU stepdaughter|NCHILD natural child|SON natural son|SONC son|STPSON stepson|STPCHLD step child|EXT extended family member|AUNT aunt|MAUNT maternal aunt|PAUNT paternal aunt|COUSN cousin|MCOUSN maternal cousin|PCOUSN paternal cousin|GGRPRN great grandparent|GGRFTH great grandfather|MGGRFTH maternal great-grandfather|PGGRFTH paternal great-grandfather|GGRMTH great grandmother|MGGRMTH maternal great-grandmother|PGGRMTH paternal great-grandmother|MGGRPRN maternal great-grandparent|PGGRPRN paternal great-grandparent|GRNDCHILD grandchild|GRNDDAU granddaughter|GRNDSON grandson|GRPRN grandparent|GRFTH grandfather|MGRFTH maternal grandfather|PGRFTH paternal grandfather|GRMTH grandmother|MGRMTH maternal grandmother|PGRMTH paternal grandmother|MGRPRN maternal grandparent|PGRPRN paternal grandparent|INLAW inlaw|CHLDINLAW child-in-law|DAUINLAW daughter in-law|SONINLAW son in-law|PRNINLAW parent in-law|FTHINLAW father-in-law|MTHINLAW mother-in-law|SIBINLAW sibling in-law|BROINLAW brother-in-law|SISINLAW sister-in-law|NIENEPH niece/nephew|NEPHEW nephew|NIECE niece|UNCLE uncle|MUNCLE maternal uncle|PUNCLE paternal uncle|PRN parent|ADOPTP adoptive parent|ADOPTF adoptive father|ADOPTM adoptive mother|FTH father|FTHFOST foster father|NFTH natural father|NFTHF natural father of fetus|STPFTH stepfather|MTH mother|GESTM gestational mother|MTHFOST foster mother|NMTH natural mother|NMTHF natural mother of fetus|STPMTH stepmother|NPRN natural parent|PRNFOST foster parent|STPPRN step parent|SIB sibling|BRO brother|HBRO half-brother|NBRO natural brother|TWINBRO twin brother|FTWINBRO fraternal twin brother|ITWINBRO identical twin brother|STPBRO stepbrother|HSIB half-sibling|HSIS half-sister|NSIB natural sibling|NSIS natural sister|TWINSIS twin sister|FTWINSIS fraternal twin sister|ITWINSIS identical twin sister|TWIN twin|FTWIN fraternal twin|ITWIN identical twin|SIS sister|STPSIS stepsister|STPSIB step sibling|SIGOTHR significant other|DOMPART domestic partner|FMRSPS former spouse|SPS spouse|HUSB husband|WIFE wife|FRND unrelated friend|NBOR neighbor|ONESELF self|ROOM Roommate|GUARD guardian|HPOWATT healthcare power of attorney",
  ),
  ...listOf("v3-RoleClass", "CAREGIVER caregiver"),
  ...listOf(
    "v2-0131",
    "BP Billing contact person|C Emergency Contact|CP Contact person|E Employer|EP Emergency contact person|F Federal Agency|I Insurance Company|N Next-of-Kin|O Other|S State Agency|U Unknown",
  ),
];
const RELIGIONS = listOf(
  "v3-ReligiousAffiliation",
  "1001 Adventist|1002 African Religions|1003 Afro-Caribbean Religions|1004 Agnosticism|1005 Anglican|1006 Animism|1007 Atheism|1008 Babi & Baha'I faiths|1009 Baptist|1010 Bon|1011 Cao Dai|1012 Celticism|1013 Christian (non-Catholic, non-specific)|1014 Confucianism|1015 Cyberculture Religions|1016 Divination|1017 Fourth Way|1018 Free Daism|1019 Gnosis|1020 Hinduism|1021 Humanism|1022 Independent|1023 Islam|1024 Jainism|1025 Jehovah's Witnesses|1026 Judaism|1027 Latter Day Saints|1028 Lutheran|1029 Mahayana|1030 Meditation|1031 Messianic Judaism|1032 Mitraism|1033 New Age|1034 non-Roman Catholic|1035 Occult|1036 Orthodox|1037 Paganism|1038 Pentecostal|1039 Process, The|1040 Reformed/Presbyterian|1041 Roman Catholic Church|1042 Satanism|1043 Scientology|1044 Shamanism|1045 Shiite (Islam)|1046 Shinto|1047 Sikism|1048 Spiritualism|1049 Sunni (Islam)|1050 Taoism|1051 Theravada|1052 Unitarian-Universalism|1053 Universal Life Church|1054 Vajrayana (Tibetan)|1055 Veda|1056 Voodoo|1057 Wicca|1058 Yaohushua|1059 Zen Buddhism|1060 Zoroastrianism|1061 Assembly of God|1062 Brethren|1063 Christian Scientist|1064 Church of Christ|1065 Church of God|1066 Congregational|1067 Disciples of Christ|1068 Eastern Orthodox|1069 Episcopalian|1070 Evangelical Covenant|1071 Friends|1072 Full Gospel|1073 Methodist|1074 Native American|1075 Nazarene|1076 Presbyterian|1077 Protestant|1078 Protestant, No Denomination|1079 Reformed|1080 Salvation Army|1081 Unitarian Universalist|1082 United Church of Christ",
);
const LISTS: Partial<Record<CatalogKind, Standard[]>> = {
  document: PAPERS,
  relation: RELATIONS,
  religion: [...RELIGIONS, ...UNSAID],
  civil: [
    ...listOf(
      "v3-MaritalStatus",
      "A Annulled|D Divorced|I Interlocutory|L Legally Separated|M Married|P Polygamous|S Never Married|T Domestic partner|U unmarried|W Widowed",
    ),
    ...UNSAID,
  ],
  visit: listOf(
    "v2-0276",
    "CHECKUP A routine check-up, such as an annual physical|EMERGENCY Emergency appointment|FOLLOWUP A follow up visit from a previous appointment|ROUTINE Routine appointment - default if not valued|WALKIN A previously unscheduled walk-in visit",
  ),
  place: [
    ...listOf(
      "v3-RoleCode",
      "ACC accident site|AMB Ambulance|COMM Community Location|CSC community service center|MOBL Mobile Unit|PTRES Patient's Residence|SCHOOL school|UPC underage protection center|WORK work site",
    ),
    ...listOf("v3-ActCode", "FLD field|HH home health|VR virtual"),
    ...UNSAID,
  ],
  nationality: UNSAID,
};

/** The countries of ISO 3166, which is what FHIR asks for them and for a nationality. */
export const COUNTRIES =
  "AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
    " ",
  );
const names = new Map<string, Intl.DisplayNames>();
const called = (type: "region" | "language", code: string): string | undefined => {
  let one = names.get(type);
  if (!one) names.set(type, (one = new Intl.DisplayNames(["en"], { type, fallback: "none" })));
  return one.of(code);
};
const country = (said: string): Standard | undefined => {
  const code = said.toUpperCase();
  return COUNTRIES.includes(code)
    ? {
        code,
        name: called("region", code) ?? code,
        system: "urn:iso:std:iso:3166",
        label: "ISO 3166",
      }
    : undefined;
};
/** `es`, `es-EC`, or one of three letters, which not every browser has a name for. */
const language = (code: string): Standard | undefined => {
  if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(code)) return undefined;
  const name = called("language", code);
  return name || code.length === 3
    ? { code, name: name ?? code, system: "urn:ietf:bcp:47", label: "BCP 47" }
    : undefined;
};

/** What may be chosen of a standard for a line of a catalogue. */
export const standardsOf = (kind: CatalogKind): readonly Standard[] => LISTS[kind] ?? [];
/** What the code of a line is in a standard, if it is of one. */
export const standardOf = (kind: CatalogKind, code: string): Standard | undefined =>
  (kind === "country" || kind === "nationality" ? country(code) : undefined) ??
  (kind === "language" ? language(code) : undefined) ??
  LISTS[kind]?.find((one) => one.code === code.toUpperCase());
/** Those whose lines may have one. Two of them may be the same for it: united, and by law. */
export const hasStandard = (kind: CatalogKind): boolean =>
  kind === "country" || kind === "language" || Boolean(LISTS[kind]);
