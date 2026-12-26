# Federated people: design of Phase 7

> **Status: built, with decisions E1 to E6 as recommended (2026-12-25).** It follows
> [FEDERATION-DESIGN.md](FEDERATION-DESIGN.md) and uses its marks, which describe commit `53f54a4`, before it:
> **New** did not exist, **Modify** existed and changed. The code is in `peers.ts`, `visits.ts` and
> `introductions.ts` of `src/server/federation/`, in `src/lib/auth/federation-plugin.server.ts`, and its limit in
> `src/domain/federation/guests.ts` and `src/server/guests.ts`. What building it changed is in
> [section 14](#14-what-building-it-changed). How it is used: [FEDERATION.md](FEDERATION.md#people-of-other-instances).

Somebody of one instance (their **home**) signs in to another (the **host**) with the account they already have.
The host never sees their password, knows them as `(instance, id)` and not by their email, and decides alone
what they may do there. This is what sharing between instances (Phase 8) will stand on. By itself it already
lets a host share with them what it shares with its own people.

It aims at that and is not a certification nor a statement of conformity with any standard it mentions.

## 1. What it does and what it does not

| It does                                                                   | It does not                                                          |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Sign in to a host by going through the sign-in of one's own instance      | Copy accounts, passwords, second factors, cookies or tokens          |
| Give each person of another instance an ordinary, marked, limited account | Join two accounts because their email is the same                    |
| End that access when the home, the host or the Hub says so                | Let the Hub sign in as anybody                                       |
| Let two instances know each other through the Hub                         | Trust by transit: B trusts A only when an administrator of B says so |
| Work while the Hub is down, for a day                                     | List the people of an instance to another                            |

## 2. What there is today

| Part                        | Where                                                                  | For this phase                                                                   |
| --------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Sign-in and sessions        | Better Auth, `src/lib/auth/server.ts`                                  | Kept                                                                             |
| One outside OIDC provider   | `genericOAuth` in the same file: provider `sso`, by code and discovery | Not used: it needs the host to reach the home, and a client secret for each pair |
| An own way of signing in    | `src/lib/auth/ldap-plugin.server.ts`                                   | The pattern: check, find the linked account, create it, open an ordinary session |
| No joining by email         | `disableImplicitLinking`; LDAP refuses it                              | Kept. A guest is never looked for by email                                       |
| Where an account comes from | `app_user_role.source`                                                 | **Modify**: one more value, `federation`                                         |
| Ending somebody's sessions  | `revokeUser` in `src/server/lease.ts`                                  | Reused. It ends sessions, chats and calls, **but not personal tokens**           |
| Personal tokens             | `resolveToken` in `src/server/api-tokens.ts`                           | **Modify**. They work without a session, so a guest must have none               |
| What a person may do        | `readUserProfile`, `readPermissionGrants`, `peopleAllowed`             | **Modify**: the limit of section 6, in one place                                 |
| Searching people            | `shareCandidates` in `src/server/share.ts`, `src/server/people.ts`     | **Modify**. Anybody finds anybody of the installation: a guest must not          |
| Keys and their changes      | `src/server/federation/signing.ts`, `instance-key.ts`                  | Reused. A node already certifies its next key with the one before                |
| Once-only messages          | `federation_nonce`                                                     | Reused                                                                           |

## 3. Two instances that know each other

Nodes do not know each other: each one only calls the Hub, and may not be reachable from another server. The
browser of the person does reach both, so signing in goes through it, and **no server calls another one**. That
adds no address for a server to be tricked into calling, and no open port.

### 3.1 The card

Each instance signs its own **card** (**New**): `instance_id`, name, `https` address, public key, and the day it was
signed. The address is its `BETTER_AUTH_URL`. It travels to the Hub in the heartbeat, only when its
administrator turns on **Personas de otras instancias**, and only then.

The Hub hands the card of A to B when an administrator of the Hub has **introduced** them. It carries it as it
is: it cannot change what is inside without breaking the signature of A.

### 3.2 Accepting

```mermaid
sequenceDiagram
  autonumber
  actor HA as Hub administrator
  participant H as Hub
  participant A as A (home)
  participant B as B (host)
  actor LA as Administrators of A and B
  A->>H: Heartbeat, with its card signed by A
  B->>H: Heartbeat, with its card signed by B
  HA->>H: Introduce A and B
  H-->>A: The card of B
  H-->>B: The card of A
  LA->>LA: Compare both fingerprints, by a means they trust
  LA->>A: "Our people may enter B"
  LA->>B: "People of A may enter here"
```

Each side decides its own half, and either half alone does nothing. From then on **B keeps the key of A as its
own**: the Hub's word no longer counts for it. If A changes its key, B follows the certificate signed by
the key before. If the new key does not follow (A was restored and linked again, which keeps its
`instance_id`), nobody of A enters until an administrator of B compares the new fingerprint.

So whoever takes the Hub can cut people off, and cannot enter as anybody. The one moment when it could deceive
is the first acceptance, and what stops it is the comparison of fingerprints, as when linking.

### 3.3 Without the Hub

The Hub renews each introduction with every heartbeat. If the host hears nothing, people go on signing in for
**24 hours** after the last renewal, and then not until it is back. Nobody local notices anything.

## 4. Signing in

It is the OpenID Connect implicit flow for an ID Token (`response_type=id_token`), with the token in the
fragment of the address. The names and the checks are those of OpenID Connect. It is offered only between
instances that accepted each other: there is no discovery, no registration of clients and no access token.

```mermaid
sequenceDiagram
  autonumber
  actor P as Browser of the person
  participant B as B (host)
  participant A as A (home)
  P->>B: Sign in with another instance: A
  B->>B: Make state and nonce, keep their hash in a cookie of 5 minutes
  B-->>P: Go to A /federation/go (client B, state, nonce)
  P->>A: The page of A, with its own session or its own sign-in
  A->>P: "B will know your name and that you are of A"
  P->>A: Continue
  A->>A: May they go out? Is B accepted? Token for B, of 60 seconds
  A-->>P: Go to the address of B in its card, with the token after the #
  P->>B: The page of B sends the token, with its cookie
  B->>B: Check everything, find (A, id)
  alt Already admitted
    B-->>P: An ordinary session of B
  else First time, and B approves one by one
    B-->>P: "Waiting for an administrator of B"
  end
```

What travels, signed with Ed25519 (`EdDSA`) by the key of the instance A, with a type of its own
(`grafito-federation-person+jwt`) so that it is never worth as another message:

| Claim              | Value                                                      |
| ------------------ | ---------------------------------------------------------- |
| `iss`, `aud`       | The `instance_id` of A and of B                            |
| `sub`              | The id of the person **for B only** (section 5)            |
| `nonce`, `jti`     | The one of B; one that A never repeats                     |
| `iat`, `exp`       | 60 seconds apart                                           |
| `auth_time`, `amr` | When they signed in at A, and whether with a second factor |
| `name`             | What B shows, always next to the name of A                 |

**B refuses the token** unless: its type and algorithm are the only ones there are; the key is the one B keeps for
`iss`; `aud` is B; its hour is right; `nonce` and `state` match the cookie of this browser; and its `jti` was not used.
Then, whether A is still accepted and introduced, the second factor if B asks for it, and whether the person
was closed.

- **The email is not sent.** Nothing needs it. So a guest gets the notices of B on its screen and not by email: an
  account from outside cannot write an address of its own.
- After the `#` the token reaches no log, no proxy and no `Referer`. The page removes it from the address before
  doing anything else. It is sent to its own server with `POST`, so `form-action` and `connect-src` in
  `src/lib/security-headers.ts` stay as they are.
- A sends the browser only to the address of the card of B. No address of the request is used, so there is no
  open redirection; `state` and `nonce` go back as they came, limited in length and shape.
- The question of A is asked the first time for each host, and again if the name of the host changes.

### Why not the usual code flow

With a code, the server of B asks the server of A for the token. It would need A to be reachable from B, which
nodes behind a NAT are not, or to pass through the Hub, which would then see each sign-in and hold the
door. OAuth advises today against the implicit flow because it leaves _access tokens_ in the browser: there is
none here. Here the token is seen by the person's browser: it says only their name and lasts 60 seconds, once,
for one browser and one host.

## 5. Who somebody is

`(instance_id, sub)`, and nothing else. `sub` is a random UUID that A makes for each person **and each host**, so
two hosts that compare notes cannot tell from it that they have the same guest. A keeps which person it is.

- Two people with the same email, or the same name, in two instances are two guests. A guest is not joined to a
  local account either, not even by an administrator.
- The guest's account needs an email in `"user"`: it gets one that is nobody's, `<random>@federation.grafito.app`,
  as LDAP does without one. `SYNTHETIC`, in `src/lib/auth/provision.server.ts`, has to know it.
- The link lives in `account`, with provider `federation:<instance_id>` and the `sub` as its id, where Better Auth
  already keeps those of the other providers.
- The login name is the one they have here, made as for the others (`uniqueLogin`), and everywhere they show as
  **Ana Pérez · Sede A**. A name that comes from outside is text, never HTML, and at most 80 characters.

## 6. What a guest may do

An ordinary account of B, with **a role for the people of A and for nobody else, that the database does not let
have more than this**:

| Allowed, if the role has it                                                  | Never                                                                                          |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `notes.read`, `notes.edit`, `notes.create`, `files.download`, `files.upload` | Every permission of administration, and `federation.*`                                         |
| `calendar.use`, `chat.use`, `calls.use`                                      | `api.use` and personal tokens: REST, WebDAV and MCP work without a session                     |
| `graph.view`, `notes.delete` of what is theirs                               | `notes.share`, `links.manage`, public links of documents and applications, `git.sync`          |
|                                                                              | `notes.export`, `mailbox.use`, `calls.record`; a password or a second factor of their own here |

- It is a list of what is allowed, so a permission added tomorrow is out of it. Two constraints and a trigger of
  `0094_federation_people.sql` hold it, whatever a screen or an order of the Hub says: that role has nothing out of
  the list, the people of other instances have only that role, and nobody else has it. `resolveToken` refuses the
  token of a guest even if there is one.
- Permissions alone are not enough. Publishing the form of a table asks only for being able to edit it
  (`tableSaveForm`, in `src/server/table.functions.ts`), and whoever runs a workspace or an organization
  hands out access by that and not by a permission. A guest is refused in those places by name, and cannot
  run either of them.
- A guest does not go on from here to a third instance: `federation.travel` is not in the list either.
- The role is called **Personas de Sede A**. It starts with `notes.read` and `files.download`, and is changed in
  **Roles** like the others, within the list.
- **A guest finds only who already shares something with them** or is in their organizations, not the whole
  installation. The people of B do find guests, with their origin.
- Classification counts as for anybody. Adding "not for guests" to what a class forbids belongs to Phase 8, with
  sharing itself.
- Personal space: none by default, with the limits there are (`src/server/space.ts`).
- The Hub cannot manage them. For `src/server/remote.ts` a guest is above the ceiling: they are a matter between
  A and B.

## 7. How it ends

| Who ends it                                                                        | What happens                                                                                          | When                                                     |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| **The home** deletes the person, or takes the permission to go out from their role | A signs an **ending** for `(B, sub)`; the Hub carries it; B closes their sessions and answers, signed | In some two minutes: a heartbeat of each side            |
| The home stops accepting B                                                         | No more tokens, and an ending for all                                                                 | The same                                                 |
| **The host** closes one guest, or all of A                                         | Sessions closed, and their next token refused                                                         | At once                                                  |
| **The Hub** withdraws the introduction, or suspends or revokes A                   | B closes the sessions of the guests of A                                                              | The next heartbeat of B                                  |
| The person signs out of B                                                          | Only that session                                                                                     | At once                                                  |
| **Nobody hears anything**: the Hub is down, or keeps an ending to itself           | The session of a guest lasts at most **8 hours**, whatever its use, and then A has to be asked again  | At most 8 hours, the promise that depends on nobody else |

The 8 hours are counted from the sign-in and kept with the guest, not with the session: Better Auth extends a
session that is used, so `assertLease`, which every request goes through, is what looks at them. The open
connections (chat, calls) are closed by the same `revokeUser`.

An ending is sent until B says that it has it, so a day without the Hub loses none. B answers for it: only
the home of a guest can end them, and only with its key.

Signing out at A does not close the sessions in B; the screen says so. What a guest wrote stays in B, which owns
it, with their name. Deleting their account in B is for its administrators, as with anybody.

## 8. Data

`0094_federation_people.sql` (it replaces the names reserved in section 15 of the general design). Only new
tables, columns in tables of the federation, and the limit of section 6 on `app_role_permission`, `app_user_role`,
`share_grant` and `share_org_member`, that only concerns guests; an installation without federation gets them empty.

| Table                                | Side     | Holds                                                                                                                                    |
| ------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `federation_peer`                    | Instance | Another one it was introduced to: card, key kept, last renewal; whether ours may go, whether theirs may come, approval and second factor |
| `federation_subject`                 | Home     | Person, host, `sub`, when they agreed, when it ended and whether the host knows it                                                       |
| `federation_guest`                   | Host     | `(instance_id, sub)`, name, local account, state: waiting, admitted or closed; who admitted them                                         |
| `federation_letter`                  | Instance | What it has to tell another one, until it answers                                                                                        |
| `federation_introduction`            | Hub      | Which two instances know each other, and who decided it                                                                                  |
| `federation_card`, `federation_post` | Hub      | The card of each instance, and what one tells another on its way                                                                         |

- When somebody is deleted at home, their row in `federation_subject` loses the person and stays until the host has
  the ending.
- The Hub keeps cards, introductions and endings on their way: identifiers, never names of people.
- Those waiting are 100 at most for each origin, and are forgotten after 7 days.
- The copy of personal data of each person (`src/server/personal-data.ts`) includes where they went and what
  was sent.

The heartbeat carries the card, the endings and their answers, with limits; what does not fit goes in the
next one. An instance of before does not send them, and simply takes no part.

## 9. Screens

- **Hub, Federación → Presentaciones**: pairs of instances. Only those whose administrators turned it on.
- **Instance, Federación → Personas de otras instancias**: for each one it was introduced to, its fingerprint,
  **Los nuestros pueden entrar allí**, **Los suyos pueden entrar aquí**, approval and second factor; who
  waits; who has come, with **Cerrar**.
- **Sign-in**: a button with the name of each instance accepted, and none without them. With more than eight, a box
  to search.
- **Account → Datos de la cuenta**, **Otras instancias**: where one has entered, when for the last time, and **Dejar
  de entrar**, which sends an ending.
- A permission for roles, `federation.travel` (**Entrar en otras instancias**), that no role has at first.

A light Hub takes part as home, so that whoever governs can visit a node as one more guest, below the limit of
section 6. As host it has nothing to show, and takes nobody.

## 10. Threats

| Threat                                                 | What stops it                                                                                              | What remains                                                                                          |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| The Hub is taken, and invents an instance or a key     | The card is signed by its own; an administrator compares; the key is kept, and changes only by certificate | Somebody who accepts without comparing                                                                |
| The Hub is taken, and keeps endings                    | 8 hours at most; the introduction lasts 24                                                                 | Those hours                                                                                           |
| **The home is taken**                                  | It is worth only its own guests in hosts that took it, below the limit; the host closes them all at once   | Whoever holds A enters as anybody **of A**, and the host cannot tell. It is what accepting A means    |
| A malicious host collects tokens                       | `aud`, one use, 60 seconds; a different `sub` for each host                                                | It knows the name of who enters                                                                       |
| Stolen or repeated token                               | `jti` once, `nonce` tied to the browser that asked, fragment                                               | Malicious software in that browser, which would also have the session                                 |
| Being signed in as somebody else (login CSRF)          | `state` and `nonce` against a cookie of the host; nothing starts without a click of the person             | —                                                                                                     |
| A host that sends people to a false page of their home | The home asks for the password only at its own address, and nobody with an open session is asked for it    | Phishing, as with any sign-in through another site. A second factor limits it, and does not remove it |
| Mixing up two homes                                    | The cookie remembers which one was asked; `iss` must be that one                                           | —                                                                                                     |
| Taking a local account through its email               | Email is neither sent nor compared; accounts are not joined                                                | —                                                                                                     |
| Climbing to administrator                              | A closed list above the role, tested against every permission there is                                     | —                                                                                                     |
| Staying after being removed                            | Endings, 8 hours, no tokens, no public links                                                               | What they downloaded or copied                                                                        |
| Collecting the names of the installation               | A guest finds only whom they already share with                                                            | The names in what is shared with them                                                                 |
| Names made to deceive ("Administrador")                | The origin always beside the name, put by the host; control characters removed                             | Two similar names of the same origin                                                                  |
| Flooding with requests                                 | A limit by address; 100 waiting for each origin; the signature is checked before anything is written       | —                                                                                                     |
| Denying it                                             | An entry on both sides for each sign-in, ending and decision, with the same `jti`                          | Each side can change its own record; the chain shows it                                               |
| Personal data in another organization                  | Only the name, after the person agrees; off by default                                                     | The institutions settle who answers for it, as in decision D8                                         |

## 11. Tests

On the bench of A, B and C, in a browser, and on PGLite for each refusal. It is accepted when:

1. Two people with the same email and the same name, in A and in C, enter B and are two guests. A local
   account of B with that email is neither touched nor joined.
2. Deleted in A, their access to B ends in two minutes. With the Hub stopped, in 8 hours (with the clock moved).
3. Each check of section 4 has its false token: other type, algorithm, key, `aud`, hour, `nonce`, `state`, browser,
   home, and the same one twice.
4. The Hub changes the key or the address inside a card, or makes one up: B does not take it.
5. A changes its key and people go on. A is linked again with another, and nobody enters until B compares.
6. Whoever is a guest, with a role that has everything, gets, of every permission in `app_permission`, only those of the list. No
   token, no public link, no published form, and the search of people does not show who shares nothing with them.
7. Nobody goes out without `federation.travel`, nor without having agreed.
8. Without the Hub, people sign in for 24 hours and not after.
9. Without federation there is no button, address, row nor permission.

## 12. Decisions for the owner

| #   | Question                                                              | Recommendation                                                                                                                                   |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| E1  | Through the browser, without servers calling each other?              | Yes. It works behind a NAT, and the Hub does not see who enters where                                                                            |
| E2  | Does the host approve each new person?                                | Yes by default; each host can turn it off for one origin                                                                                         |
| E3  | How long may somebody go on when nobody hears that they were removed? | 8 hours. Less makes them go back to their instance more often; a click when their session there is still open                                    |
| E4  | Is the email sent?                                                    | No. An institution hands over less; guests get no notices by email                                                                               |
| E5  | May guests have personal tokens, WebDAV or MCP?                       | No. They work without a session, and would outlive the 8 hours. [Phase 10](FEDERATION-MCP-DESIGN.md#4-the-key) makes one exception, only to read |
| E6  | May an administrator join a guest and a local account?                | No, not in this version                                                                                                                          |

## 13. In which order

1. Cards, introductions and acceptance, with their screens. Nobody can sign in yet.
2. The limit on guests: permissions, tokens, links, searching people. Tested before there is any.
3. Signing in, and those who wait.
4. Endings, the 8 hours, and the bench.

Size L, as estimated. The most delicate part is the second, because it touches what every account goes through:
it goes in a commit of its own, and must change nothing for whoever is not a guest.

## 14. What building it changed

- **A role for each origin** instead of choosing one. Chosen freely, a role of B could have been given more later by
  whoever did not think of the guests. With its own, the database can hold the limit, and each origin can have
  a different one.
- **Guests get no email.** The proposal said that they could write an address; the code does not let an account
  from outside do it, and it was right.
- **The second factor is that the account has it on** at its home (`amr` with `mfa`). For somebody whose home signs
  in by LDAP or another provider, the home does not know, and says no.
- **The Hub does what a node does**, as one more instance: it exchanges with itself what a node sends in its
  heartbeat.
- **The card changes once a day at most**, so that the Hub sends the introductions again only when something is
  different. Up to 100 introductions for each instance.
- An address is `https`. `http` is only for `localhost` and its names, for tests on one machine.

What is tested is in round 173 of [TEST.md](../TEST.md).
