# Salud, a hospital information system: design

> **Status (2026-12-30): Salud, the registration of persons and patients, and Citas are built** ([what there is](#what-there-is)); the rest is design. **Not for real patients yet** ([section 12](#12-before-the-first-real-patient)).
> Analysed commit: `f3cc469`, version 1.0.0, 139 migrations.
> The country and the size of the first centre are not decided ([section 14](#14-decisions)). What depends on them is marked **country**.

A family of modules on the core of Grafito, off by default, to look after patients: from their admission to their discharge. It has
**one icon, Salud**, and its parts are inside it. Everything Grafito does today stays as it is, with Salud on or off.

It is neither a certification nor a statement of legal compliance. Before any real patient, it needs the review of [section 12](#12-before-the-first-real-patient).

## 1. What a hospital is not like the rest of Grafito

Read in the code while designing this. Each one is a rule of Grafito that is right for documents and wrong for a clinical record.

| #   | Today                                                                                                              | In Salud                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | An administrator holds every permission, on the server (`allows`) and in the browser (`setPermissions`)            | Running the system gives no access to a record. The permissions of Salud are **held only by a role that has them**                                                                            |
| S2  | Whoever is in an organization sees what is of it                                                                   | Belonging is not enough: somebody opens a record because they **care for that patient**                                                                                                       |
| S3  | The log (`audit_event`) is free text, is pruned (365 days at first), and says who changed something                | Who **read** each record is kept too, apart, by patient, for as long as the record                                                                                                            |
| S4  | A document is saved over, its versions are pruned, and it can be deleted for good                                  | What is signed is never changed nor deleted. It is corrected with another entry, and the first one stays in sight                                                                             |
| S5  | Search, Grafeno, assistants (MCP), the API, WebDAV, public links and the federation reach the content of documents | None of them reaches a record. Each one that ever does is decided by itself. Grafeno holds **who is whose, by ids only**, apart from the documents: decided on 2026-12-31 for the family tree |
| S6  | The bell and the mail say what something is about                                                                  | They say that there is something, and never of whom nor what                                                                                                                                  |
| S7  | Notes and tables are in clear in the database, and so are the copies unless `BACKUP_PASSWORD` is set               | What is written of a patient is encrypted in the database, and Salud does not turn on with copies in clear                                                                                    |
| S8  | One server. When it stops, one waits                                                                               | Care goes on with the system down, and what was done meanwhile is entered later ([section 11](#11-when-it-is-down))                                                                           |

S1 is the only one that changes the core. The others are kept inside the module.

## 2. The family

```mermaid
flowchart TB
  S[salud: patients, staff, access, records] --> A[Admisión]
  S --> C[Citas]
  A --> K[Consulta]
  C -.-> K
  A --> H[Hospitalización]
  K --> H
  K --> F[Farmacia]
  F --> I[(Inventario)]
  K --> L[Laboratorio]
  K --> R[Imagen]
  A --> J[Caja]
  R -.-> O[(Orthanc, optional)]
```

| Module             | Name            | Holds                                                                                          | Needs                          | Works better with                |
| ------------------ | --------------- | ---------------------------------------------------------------------------------------------- | ------------------------------ | -------------------------------- |
| `salud`            | Salud           | Patients, identifiers, duplicates, health staff, services, who may open what, the log of reads |                                |                                  |
| `salud-admision`   | Admisión        | Encounters: arrival, triage, who is waiting, transfer, discharge                               | `salud`                        |                                  |
| `salud-citas`      | Citas           | Agendas, slots, appointments, waiting list, who did not come                                   | `salud`                        | `calendario`, `videollamadas`    |
| `salud-enfermeria` | Enfermería      | Who came and waits, vital signs, recommendations, contraceptives, procedures                   | `salud`                        | `salud-citas`                    |
| `salud-consulta`   | Atención médica | The clinical record: notes, problems, allergies, background, prescriptions, certificates       | `salud`                        | `salud-citas`, `firmas`          |
| `salud-hospital`   | Hospitalización | Wards, rooms, beds, rounds, nursing, fluid balance, medication given, epicrisis                | `salud-consulta`               | `salud-farmacia`                 |
| `salud-farmacia`   | Farmacia        | Catalogue of medicines, dispensing by batch, returns, controlled ones                          | `salud-consulta`, `inventario` |                                  |
| `salud-lab`        | Laboratorio     | Orders, samples, results, validation, critical values                                          | `salud-consulta`               |                                  |
| `salud-imagen`     | Imagen          | Orders, reports, the pictures                                                                  | `salud-consulta`               | Orthanc                          |
| `salud-caja`       | Caja            | What was done and its price, who pays, collected and owed                                      | `salud-admision`               | An invoicing module, **country** |

Surgery, obstetrics, vaccination, blood bank, emergencies with ambulances and dentistry come later, each as one more of the family.

### How it fits in the modules

Everything of [MODULES-DESIGN.md](MODULES-DESIGN.md) holds: a switch for each, for all organizations or some, one door, tests of off and on again.
Two things are missing in the registry and are built first, for any family of the ERP:

- **`within`**: a module is part of another. In **Extensiones** it is shown under it, and with the parent off it is off.
- **Sections**: the window of a family (`src/app/module-windows.ts`) is one, and each member adds its section. Without the member, or
  without its permission, its section is not there.

Names in the code: `clinic`. `health` is taken by the address that says whether Grafito is up (`/api/health`). So `/clinic`,
`clinic_*` in the database, `clinic.*` for the permissions, `src/domain/clinic/`, `src/server/clinic/`, `src/components/clinic/`.

### Which ones for whom

| Centre          | Modules                            |
| --------------- | ---------------------------------- |
| Consulting room | Salud, Admisión, Citas, Consulta   |
| Health centre   | Those, Farmacia, Laboratorio, Caja |
| Hospital        | All                                |

## 3. The window

One window, **Salud**, with the sections on its left. Each person opens on what they do.

| Section                     | Shows                                                                                                                        | First for           |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| **Pacientes**               | Search by name, document, date of birth or number of record; new. With Admisión on, also who is here now and every admission | Admission           |
| **Agenda**                  | Day and week by professional, service or room; free slots                                                                    | Admission, doctors  |
| **Mi consulta**             | The patients of today of whoever looks, in order                                                                             | Doctors             |
| **Hospitalización**         | The map of beds, each ward, what is due now                                                                                  | Nursing             |
| **Farmacia**                | Prescriptions to dispense                                                                                                    | Pharmacy            |
| **Laboratorio**, **Imagen** | Orders pending, in progress, to be validated                                                                                 | Laboratory, imaging |
| **Caja**                    | Open accounts                                                                                                                | Cash desk           |
| **Configuración**           | Services, staff, agendas, beds, catalogues, prices, forms                                                                    |                     |

A patient opens in a tab of their own. Its header is always in sight and never scrolls: name, age, sex, document, number of record,
**allergies**, and where they are now. Two patients open at once are told apart by it, and every form that is sent shows whose it is.
Below: summary, timeline, notes, problems, medication, results, documents, encounters.

It works from the keyboard, on a tablet at the bedside, and in the languages of Grafito.

## 4. Who may open what

Four questions, all on the server, in one place (`src/server/clinic/door.ts`). All must say yes:

1. Is the module on, and on for that organization?
2. Does the **role** have the permission? With S1: an administrator does not have it for being one.
3. Is there a **reason to be with that patient**?
4. Does the type of entry ask for more? Some are reserved.

### Permissions

| Key                                                                | For                                                                              |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `clinic.use`                                                       | Opens the module: finding a patient and their identification                     |
| `clinic.register`                                                  | Creating patients, admission, appointments                                       |
| `clinic.read`                                                      | Reading the clinical record                                                      |
| `clinic.nurse`                                                     | Vital signs, nursing notes, giving medication                                    |
| `clinic.practise`                                                  | Notes, diagnoses, prescriptions, orders, discharge. Needs a professional licence |
| `clinic.dispense`, `clinic.lab`, `clinic.imaging`, `clinic.charge` | Pharmacy, laboratory, imaging and cash desk                                      |
| `clinic.manage`                                                    | Services, beds, catalogues, prices. **No record**                                |
| `clinic.supervise`                                                 | The log of reads, duplicates, emergency accesses                                 |

All out of reach of a Hub, and none given to anybody when installing: the first one to supervise is named by the administrator, and that is
written down. An administrator could still name themself. It cannot be prevented in a system they run, so it is **said**: to whoever
supervises, at once, and it stays in the log. Who holds the keys of the server can also read what it holds; the contract with them covers that, not the code.

### The reason

Somebody with `clinic.read` opens the record of a patient who:

- has an encounter open in a service they work in, or closed less than some days ago (30 at first);
- has an appointment with them, or an order for their service;
- was put in their care by name.

Anybody else sees the identification and **Abrir en caso necesario**: they write why, it opens for some hours, the patient's header says
so, and whoever supervises gets it in their list to review. Nobody is left without care for a permission, and no such access goes unseen.

Reserved entries (mental health, violence, some infections; the list is **country**) say that there is something reserved, to those who
have the reason but are not of that service, and ask for the same step.

### The log of reads

`clinic_access`: who, which patient, which part, with which reason, when, from where. Of what is opened and of what is printed, exported or
found in a list. It is written **before** the answer: if it cannot be written, it does not open. Nobody changes it, pruning does not touch it, and
each row carries the digest of the one before, so a missing one shows. A patient may ask who has read their record, and this answers it.

## 5. Data

Everything has its organization (`org_id`, restrict on delete). A patient belongs to the **institution**, the top organization of the tree: its centres share
the patient, and the encounters belong to each centre.

| Table                                                    | Holds                                                                                                                                                 |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clinic_patient`                                         | Number of record, names, sex, gender, date of birth **and how exact it is**, contact, who to call, deceased                                           |
| `clinic_patient_id`                                      | Documents, each with its type and country. The same one twice in an institution is not allowed                                                        |
| `clinic_patient_link`                                    | Two records of the same person: which one stays. It is undone without losing anything                                                                 |
| `clinic_staff`, `clinic_service`, `clinic_staff_service` | Who works, with which licence, valid until when, and in which services                                                                                |
| `clinic_encounter`                                       | One time they are cared for: type (consultation, emergency, admission, home, at a distance), service, who answers for it, status, times, how it ended |
| `clinic_encounter_event`                                 | Every change of status, service, bed or who answers. Only added to                                                                                    |
| `clinic_agenda`, `clinic_slot`, `clinic_appointment`     | When each one sees patients, and the appointments                                                                                                     |
| `clinic_form`, `clinic_form_version`                     | The forms of each type of note. A note keeps the version it was written with                                                                          |
| `clinic_entry`, `clinic_entry_version`                   | Notes, by encounter: draft, signed, amended, entered in error                                                                                         |
| `clinic_problem`, `clinic_allergy`, `clinic_background`  | What is true of the patient beyond one encounter, with who said it and when. "No known allergies" is an answer, different from not having asked       |
| `clinic_observation`                                     | A measure: what, value, unit, when, who. Vital signs and results                                                                                      |
| `clinic_order`, `clinic_order_event`                     | What is asked for: a test, a picture, a referral, a diet. Its status and its result                                                                   |
| `clinic_medicine`, `clinic_prescription`, `clinic_dose`  | Catalogue; what is prescribed (dose, unit, route, how often, until when); each dose given, or not and why                                             |
| `clinic_dispense`                                        | What the pharmacy gave, with the movement of Inventario that it made                                                                                  |
| `clinic_bed`, `clinic_bed_stay`                          | Beds and who has been in each. **One patient in a bed at a time**, by an index and not by the screen                                                  |
| `clinic_charge`, `clinic_payment`                        | What was done with the price of that day; what was paid                                                                                               |
| `clinic_file`                                            | Attached files, in MinIO and encrypted. **Not documents of the vault**. In both lists of `docker/backup/grafito-backup` in the same change            |
| `clinic_code_system`, `clinic_code`                      | Diagnoses, procedures and tests of the catalogue that was loaded, with its version and dates                                                          |
| `clinic_access`                                          | The log of reads                                                                                                                                      |

Rules of all of them:

- **Nothing is deleted.** Deleting an account leaves the name of who wrote. An organization with patients is not deleted, as one with stock today.
  How long it is kept is **country**; once over, somebody decides, and nothing goes by itself.
- **Every write is one transaction** with its event, and says which version it saw: two people on the same note do not overwrite each other.
- **What happened and when it was entered are two times.** After a power cut they differ by hours.
- **Quantities are `numeric` with their unit**, never text nor floating point. A dose without a unit is not saved.
- **Codes keep the text of that day** beside the code, so a new catalogue does not rewrite the past.

### The life of a note

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Draft: writes
  Draft --> Signed: signs
  Signed --> Amended: adds to it, or corrects
  Signed --> Error: it was not of this patient
  Amended --> Amended
```

A draft is of whoever writes it, and is not read as part of the record. Signing asks again for the password, or the code of the second factor, checks the licence, and freezes the
content with its digest. An amendment is one more version, and the ones before are one click away. **Entered in error** crosses it out and keeps it. Whether this
signature is enough in law, or one with a certificate is needed, is **country**; `firmas` can sign the PDF of what must leave the building.

### Statuses of an encounter

`planned`, `arrived`, `triaged`, `in-progress`, `onleave`, `finished`, `cancelled`, and `entered-in-error`: those of `Encounter` in HL7 FHIR R4, so nothing has to
be translated on the day another system asks ([Encounter, R4](https://hl7.org/fhir/R4/encounter.html)).

### Encryption

What is written of a patient (notes, problems, results, contact) is sealed with a key **of each patient**, itself sealed with the key of the installation, on the pattern of
[ADR 0001](adr/0001-file-encryption.md) for files. A stolen copy of the database says nothing without the key, which is kept apart.
What has to be searched stays out: number of record, statuses, dates and codes. Names and documents are found by a keyed digest of each word, so
**the search is by whole words or their beginning, and not by any piece**. Those digests still tell which patients share a name to whoever has the database, though not which name. Losing the key loses the records: Salud does not turn on until a copy of it is confirmed.

## 6. What it takes from Grafito, and what it does not

| Of Grafito                                              | How it is used                                                                                                                                              |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts, second factor, roles, organizations, sessions | As they are. The second factor is required of whoever reads records                                                                                         |
| Inventario                                              | Medicines are its items and the pharmacy one of its warehouses. Dispensing writes its movement **through its own server function**, in the same transaction |
| Calendario                                              | Shows the appointments, read only, to whoever may see them in Citas, with the patient's name: it is read for each person and never shared                   |
| Videollamadas                                           | The room of an appointment at a distance. Accounts only and inside, as decided, so for now between professionals and **not with patients**                  |
| Firmas, Office                                          | Certificates and consents as PDF, kept in `clinic_file`                                                                                                     |
| Bell, mail                                              | "Tienes un resultado nuevo", which opens it after signing in                                                                                                |
| Tablas, Aplicaciones                                    | **Not used** for the record: they are shared, published and saved over                                                                                      |
| Chat                                                    | Outside. A link to a patient says nothing to whoever may not open it                                                                                        |
| Search, Descubrimiento, assistants, WebDAV, API v1      | Outside. The guard of [section 10](#10-tests-that-guard-it) proves it                                                                                       |
| Federation                                              | Outside. Two hospitals exchange with FHIR ([section 8](#8-other-systems)), with the consent of the patient                                                  |
| Personal data                                           | Of a member of the staff, what they did, without patients. What a patient asks for is another paper: their record, by whoever supervises                    |

## 7. What must be right in each part

- **Patients.** Before creating one, it searches: same document, or similar name and date of birth. Whoever arrives without identification is admitted at once as unknown, and is
  identified later. A newborn is linked to their mother.
- **Triage.** The scale is configured (five levels at first). It orders the list; it does not decide.
- **Appointments.** Two people cannot take the same slot: one after another for each agenda, as the stock does. Overbooking is a permission, and is seen.
- **Prescriptions.** Medicine, dose, unit, route, how often, how long: each its own field. The allergies are in sight while prescribing. A prescription is not changed: it is
  stopped, and another one is made.
- **Giving medication.** Right patient, medicine, dose, route, time: the screen shows the five together, with a bar code later. Not given is also written, and why.
- **Beds.** Free, taken, to be cleaned, out of use. A transfer frees one and takes the other in the same transaction.
- **Pharmacy.** Batch and expiry, the one that expires first goes out first, none expired. **Inventario has neither today**: they are added there, for everybody, before this phase.
  Controlled medicines need a second person.
- **Laboratory.** Asked for, sample taken, received, result, **validated**. Before that, only the laboratory sees it. A critical value asks who was told, and when. A corrected result keeps the one before.
- **Imaging.** The report is here. The pictures are in a DICOM server, [Orthanc](https://orthanc.uclouvain.be/book/faq/licensing.html), one more optional container like Collabora, asked only
  through Grafito, which checks who may see them. Without it, the report and attached files.
- **Cash desk.** The price is that of the day it was done. Nothing is erased: it is reversed. The invoice is of an invoicing module, **country**. What is owed never stops care: no screen of care asks for it.

### What it does not do on purpose

**It suggests no diagnosis nor dose, and warns of no interaction.** Software that does it for a patient may be a medical device, with its own regulation. In the
European Union, the [guidance on software](https://health.ec.europa.eu/document/download/b45335c5-1679-4c71-a91c-fc7a4d37f12b_en) counts among them what alerts of adverse interactions inside a clinical record, as
[explained of its first revision](https://www.nsf.org/au/en/life-science-news/mdcg-2019-11-rev-1-important-updates-for-medical-device-software-mdsw-manufacturers); other countries
draw the line elsewhere. It shows what was written, and the professional decides. The same goes for assistants: no artificial intelligence over a record. Changing it is a decision of its own, with whoever knows the rules of that country.

## 8. Other systems

- **FHIR R4** as the way out and in, not as the way of keeping. First, exporting the record of a patient; then an API with its own door, keys and log, apart from `/api/v1`. The names and statuses of the tables were chosen to map to it.
- **Analysers and older systems** speak HL7 v2 or ASTM. A connector in its own container, later, that puts the results as not validated.
- **Diagnoses.** ICD is loaded from the file the country uses, ICD-10 or ICD-11, and is not in the repository. WHO gives ICD-11
  [without the right to change it](https://www.who.int/publications/m/item/icd-11-terms-of-use-and-license-agreement).
- **SNOMED CT** needs a licence that depends on the country ([conditions](https://www.nlm.nih.gov/healthit/snomedct/snomed_licensing.html)). Nothing depends on it.
- **LOINC** for tests is optional. Its terms are to be read before including any of it.

## 9. Next to GNU Health

Tryton is a general ERP; [GNU Health](https://docs.gnuhealth.org/his/features.html) is the hospital system made on it, with
[more than 40 packages](https://pypi.org/project/gnuhealth-all-modules/) and under GPL 3 or later.

| Matter              | GNU Health                                      | Salud                                                                             |
| ------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------- |
| State               | Built and used for years                        | This paper                                                                        |
| Reach               | Much wider: genetics, obstetrics...             | What the phases say                                                               |
| Shares with Grafito | Nothing: another program, accounts and database | Accounts, organizations, stock, signatures and backup, in one desktop             |
| Its code            | Python on Tryton                                | None of it is used. Its list of modules serves to check that nothing is forgotten |

**If a hospital needs the whole of it this year, the honest answer is to install GNU Health.** Salud is worth it when the centre already works in Grafito, or starts small and grows with it.

## 10. Tests that guard it

Besides those of any module:

- **Nothing leaks.** A patient with a word that exists nowhere else is created, with a note, a result and a file. Then the word is looked for in the search, Grafeno, MCP, API, WebDAV, bell, mail, `audit_event`, the logs of the
  containers, the federation, and a `pg_dump`. It is in none.
- **Every function goes through the door.** Read from the code, as `module-door.test.ts` does: one that answers without writing in `clinic_access` fails.
- **A table of who and what**: each role, with and without a reason, on each type of entry; administrators included, with nothing.
- **Never deleted**: no `delete` nor `update` on what is signed, checked in the code and by a trigger in the database.
- **At once, on Postgres**: two in the same bed, slot, last batch and note.
- **Restored**: a copy opens on another machine, with the key, and the signatures and the log still add up.
- **Load**: 200,000 patients and 5 million observations, with the header of a patient under half a second.
- Always invented patients. **No real one in tests, examples nor screenshots.**

## 11. When it is down

After a power cut Grafito comes back by itself when the power does. For documents that is enough. For a ward it is not.

| What               | Needed                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Power              | A UPS for server and network, that shuts it down in order                                                                                                    |
| A second server    | Postgres replicated and files too, with a written way to go over to it. **The biggest work outside the module**                                              |
| Copies             | Continuous (WAL), so that minutes are lost and not hours; encrypted; one outside the building; **restored on another machine every month**                   |
| Without the system | Every hour, each ward leaves on its own computer a sealed sheet of its patients: who, bed, allergies, medication due. Paper forms, the same as on the screen |
| Afterwards         | What was done is entered with its real time, and marked as entered later                                                                                     |
| Updates            | In a window agreed on, after rehearsing on a copy, with the way back ready                                                                                   |

A consulting room can do with the UPS, encrypted copies and paper.

## 12. Before the first real patient

None of this is code, and without it the switch is not turned on:

1. Somebody answers for the clinical side, and somebody for the data.
2. The law of the country is read by whoever knows it: records, personal data, signature, how long, prescriptions, invoicing, and whether it is a medical device.
3. Clinical staff has gone through each screen with invented patients, and a list of what can harm a patient has been written, with what prevents it.
4. Somebody from outside has tried to break in.
5. The copy has been restored and the day without a system rehearsed.
6. It runs beside the way they work today, in one service, before replacing it.

## 13. Phases

Each one is of use by itself, goes off by default, and has its tests, documents and review. Real patients are not before phase 2 is closed **and** section 12 is done.

| Phase                         | Is                                                                                                                                                                             | Done when                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| **0. The ground**             | In the core: `within`, sections, and permissions an administrator does not hold. In `salud`: the door, the reason, the log of reads, encryption by patient, the guard of leaks | The table of who and what passes with an invented patient and no other screen                 |
| **1. Patients and admission** | Pacientes, Admisión, Citas, services and staff                                                                                                                                 | Somebody arrives, is found or created, waits, and is seen; two at the desk take no slot twice |
| **2. The consultation**       | Notes with signature, problems, allergies, vital signs, prescriptions and orders on paper, certificates, export of the record                                                  | A whole day of a consulting room is done without anything else                                |
| **3. Hospitalization**        | Beds, rounds, nursing, medication given, discharge, the sheet for when it is down                                                                                              | From admission to epicrisis, with two transfers and a power cut in between                    |
| **4. Pharmacy**               | Batches and expiry in Inventario; dispensing, returns, controlled ones                                                                                                         | What is dispensed adds up with the stock after 10,000 movements at once                       |
| **5. Laboratory and imaging** | Orders to validated results, critical values, Orthanc                                                                                                                          | A result cannot be read before it is validated, nor missed after                              |
| **6. Cash desk**              | Prices, who pays, accounts. Invoicing in its own module                                                                                                                        | The day closes and adds up                                                                    |
| **7. Outside**                | FHIR, analysers, reports for the authorities (**country**)                                                                                                                     | A record goes to another system and comes back the same                                       |

**Clientes y proveedores**, the next one of the ERP before this, is not needed until phase 4 (who sells the medicines) and 6 (who pays). Patients are never in it.

### What there is

Migrations `0140` to `0147`, of phases 0 and 1, and part of 2:

- The family in the registry (`within`), its icon and one window with a menu on its left, a tree: **Pacientes**, **Personas**, **Citas**
  and **Configuración → Catálogos**. What is written on top finds a line, and the starred ones go first.
- **Persons** (`0144_clinic_people.sql`): everybody Salud knows is one row of `clinic_patient`. A patient is a person with a number, so
  every patient is a person and not every person a patient, and nobody is written twice. A person says less: who they are, birth, residence
  and family. A new patient may be somebody of **Personas**, and what is known of them is filled in. There are no admissions: registering a
  patient is the admission. The tables of `0140` for them stay, and nothing writes in them.
- **Family**: the father, the mother and the spouse are persons too, found or registered from the form. Nobody may be above themselves. It is in
  the sealed data, with its history, and as ids in `clinic_kin`, from where it goes to a namespace of Grafeno of its own (`….clinic`,
  `server/graph/clinic-sync.ts`) without a name or a document. It is for the family tree, which has no screen yet.
- **Patients**: registered once in each institution, with their documents, date of birth (exact or not), contact and who to call. One with a
  document that is there already is not made: the one who has it is offered. One who looks like another (the same names, or a name and
  the same date of birth) is asked about. Somebody not identified is registered too, and named later. Every version is kept.
- **The window**: tabs, a menu that folds and tables whose columns are chosen, as in [MODULES-DESIGN.md](MODULES-DESIGN.md#the-window-of-a-module).
  A patient opens in their form, which goes from side to side of the window.
- **What is asked of a patient** (`domain/clinic-fields.ts`), by tabs: personal data, birth, residence, family, additional,
  representative and contacts. All of it is sealed with the rest, so a field is never a column. A field shows only when it makes sense for
  them, and what was written in it is kept. Each institution chooses which ones it requires, except their identification, which always is.
  It is looked at when somebody saves: the patients there are stay as they are, and what they lack is asked for the next time.
  Nothing is required of somebody unidentified: their number is their provisional identification, and they are named later in the same
  record. When they are, it is asked whether they were there already. Two records are not merged yet.
- **Catalogues** (`0142_clinic_appointments.sql`, `0143_clinic_catalogs.sql`, `domain/clinic-agenda.ts`): services, specialties,
  professionals, rooms and types of appointment are of each centre; the other twenty-six, which say something of a patient, of the
  institution. What they begin with is in the code (`server/clinic/catalog-start.ts`), those of Ecuador, and **each one is written in the
  database the first time somebody asks for it**: a module that is not used takes no room. Code and name are once.
  Cantons and parishes are those of INEC (223 and 1,285, 2026). Deleting is only logical: it is no longer offered, whatever has it keeps it, and it may be restored. What is of a patient is sealed, so
  nobody can tell who uses it, and deleting it for good would leave them without what they say. What an appointment to come needs is not
  deleted. Whoever has `clinic.manage` makes one where it is chosen.
- **The codes of the catalogues** (`0147_clinic_standards.sql`, `domain/clinic-standards.ts`) are those that [FHIR R4](https://hl7.org/fhir/R4/terminologies-systems.html)
  says for each datum, so two systems mean the same by them:

  | Catalogue              | Codes                                                                         | With a code of its own               |
  | ---------------------- | ----------------------------------------------------------------------------- | ------------------------------------ |
  | Types of document      | `v2-0203`: `NI`, `PPN`, `VS`, `U`                                             | Refugee card                         |
  | Relations              | `v3-RoleCode`; `v3-RoleClass` for a carer and `v2-0131` for who is not family |                                      |
  | Marital status         | `v3-MaritalStatus`, and `UNK` of `v3-NullFlavor`                              |                                      |
  | Religion               | `v3-ReligiousAffiliation`                                                     | None, Deism                          |
  | Languages              | BCP 47                                                                        |                                      |
  | Countries, nationality | ISO 3166                                                                      | Arab, Korean: neither is one country |
  | Places of attention    | `v3-RoleCode` of a location, and `VR` of `v3-ActCode`                         | Shelter, foster home, street         |
  | Types of appointment   | `v2-0276`                                                                     |                                      |

  A line says which one it is, and a new one may take any of theirs. Two lines may be the same for a standard, as living together and doing so by law.
  What a patient has is the id of a line, so changing its code changes nothing of them, and a code that somebody had written is kept. **What has
  no equal is not given the nearest one**: education (HL7 joins the level and whether it was finished), ethnicity, occupation,
  insurance, prefixes and suffixes (plain text in FHIR), provinces, cantons and parishes (INEC). Procedures, contraceptives, reasons and
  specialties are SNOMED CT in FHIR, which needs a licence of the country. Of sex, `transfemale` and `transmale` are `transgender-female` and `transgender-male`
  of `gender-identity`, which R4 keeps apart from `gender`.

- **Citas** (`server/clinic/appointments.ts`): the hours of each professional, in their time zone, say the free times. Giving one holds the
  professional, the room and the patient, in that order, looks again at what is taken, and offers the nearest free times when it clashes. The
  same function changes it, with what it said kept and sealed. Who comes is
  marked as arrived, and then as seen. The section is a table with its filters and the form of an
  appointment, with no calendar of its own. By days and hours they are in **Calendario**, read only, with a box for each centre
  (`appointmentsInCalendar`). It is there for whoever has `clinic.appoint` while Citas is on, starts off, and each person chooses for themselves.
- **Enfermería** (`0145_clinic_nursing.sql`, `domain/clinic-nursing.ts`, `server/clinic/nursing.ts`): the way is patient, appointment, nursing and
  consultation, and **nursing may be skipped**. Each service says its first step (`clinic_service.first_step`): nursing, or straight to be seen, as a future
  nutrition would. Whoever arrives gets it in `clinic_appointment.stage` (`nursing`, then `ready`), and may be sent there or past it by hand. With the module off
  nobody waits. An attention is one sealed row, and each version of it is kept in a table that the database does not let anybody change. What is measured goes with the age:
  sitting and lying down from 65 on, the head below five, the position of the height between 18 months and five years, corrected by the 0.7 cm of the WHO standards. Mean pressure,
  corrected height and body mass index are worked out and not kept. What is always measured may be missing with its reason.
  The limits are of what can be written: **nothing says whether a value is healthy** until somebody clinical gives those ranges with their source.
  Somebody without an appointment may come only to be measured, for a procedure or for what is handed out. Pain goes from 0 to 10, consciousness has the five
  levels of NEWS2 of the Royal College of Physicians, and it is said whether the oxygen was measured breathing room air. No score is worked out.
- **What is known of a patient** (`clinic_background`, `server/clinic/background.ts`): allergies, blood type, health problems and the rest of their background are of the
  patient and not of one attention. Nursing and physicians write them, each with who and when; what is no longer so is ended with its why and not taken away. Not having asked
  about allergies is not the same as having none, and what there is stays on top of both forms.
- **Atención médica** (`0146_clinic_care.sql`, `domain/clinic-care.ts`, `server/clinic/care.ts`): whoever is through nursing, or skipped it, waits here. An attention may be left
  as a draft, which another physician of the centre may take up and which is not in the record. To end, it needs a reason, an answer about allergies, one main diagnosis at least
  and where it was. Diagnoses are of the ICD-10 that is loaded, and only without one are they written by hand. Once it ended, only who did it corrects it, and every version is
  kept. The prescription and the orders are printed, and go nowhere else yet: there is no catalogue of medicines nor laboratory.
- **The page of a patient is of who they are.** No module adds a tab to it: what each one knows of them is in the module itself (the clinical record, in **Atención médica**).
  A new module does the same, unless somebody asks for that tab.
- **The international lists** (`domain/clinic-codes.ts`, `server/clinic/codes.ts`): ICD-10 for diagnoses and LOINC for the laboratory, the same
  for the whole installation. Their texts belong to WHO and PAHO, and to Regenstrief, so **they are not in this repository**: an administrator loads the official
  file in **Catálogos**, and the browser reads it. For Ecuador, ICD-10 is in the dictionary of hospital discharges of INEC (18,444 codes). LOINC is
  downloaded from loinc.org with a free account, after accepting its licence. The diagnoses of **Atención médica** come from the first; nothing uses LOINC yet.
- **Encryption by patient** from the first one, with search by digests, and the change of key of the installation.
- **The log of reads**, that no screen shows until there is a part for audit, written before the answer, that the database does not let anybody change nor delete, and seen by `clinic.supervise`.

Where it is not as designed, and until when:

| Of the design                                     | Today                                                                                                                                                                       | Until                         |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| S1: an administrator holds no permission of Salud | They hold the seven there are, with `clinic.nurse` and `clinic.practise`, which open the clinical record                                                                    | Before the first real patient |
| S7: Salud does not turn on with copies in clear   | It does: what is of a patient is sealed in the copy too, and the key is not in a plain one. It does not work without the key. Nobody is asked yet to confirm a copy of it   | Before the first real patient |
| The reason to be with a patient, and the reserved | Not there: whoever may see patients, or their clinical record, sees those of their institutions                                                                             | Before the first real patient |
| The digest of the row before, in the log          | Not there. The database refuses changes, and somebody with its password could take that away                                                                                | Before the first real patient |
| A search or a list in the log                     | It says how many were shown, and not which                                                                                                                                  | Before the first real patient |
| Health facilities                                 | There is no catalogue of them                                                                                                                                               | When something needs it       |
| `clinic_patient_id`, sex and gender, deceased     | The documents are inside the sealed data, with a digest apart; one field for sex; no deceased, nor country of a document                                                    | With the country              |
| Staff, triage, transfer, joining two records      | Not there. A professional is a line of a catalogue and not an account, so nobody has an agenda of their own; no waiting list, repeated appointments, holidays nor reminders | The rest of phase 1           |

## 14. Decisions

The recommended option is taken unless somebody says otherwise. Those with a star change what is built in the first phases.

| #        | Question                                     | Recommended                                                                | Instead                                                                                                                     |
| -------- | -------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **1** \* | Which **country**?                           | **Not decided.** Phases 0 and 1 can start without it; phase 2 cannot close | Documents, forms, signature, time to keep, reports, invoices                                                                |
| **2** \* | Which **centre** first?                      | A consulting room or a small centre                                        | A hospital: phase 3 and the second server come much sooner                                                                  |
| 3        | One module or a family?                      | A family with one icon                                                     | One big module: admission would come with everything                                                                        |
| 4        | May an administrator read records?           | No                                                                         | Yes, as the rest: simpler, and hard to defend                                                                               |
| 5        | Who opens the record of somebody not theirs? | Whoever says why, and it is reviewed                                       | Nobody: somebody would be left without care. Everybody: no privacy                                                          |
| 6        | A record for each centre or one?             | One for each institution                                                   | Each centre its own: safer apart, worse care                                                                                |
| 7        | Encryption by patient in the database?       | Yes                                                                        | Only disk and copies: simpler, a complete search, less protection                                                           |
| 8        | In this repository, or in another?           | In this one, off by default                                                | Another one, like Grafito OS: its own pace, but the core would need an interface for modules from outside, which it has not |
| 9        | The same installation as the documents?      | Yes for a consulting room. A hospital, **one of its own**                  | Always the same: less to run, and a fault of one reaches the other                                                          |
| 10       | A portal for patients?                       | Not now                                                                    | It opens the system to the Internet: another design                                                                         |
