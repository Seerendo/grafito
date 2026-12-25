# Sharing between instances: design of Phase 8

> **Status: built, with decisions G1 to G7 as recommended (2026-12-25).** It follows
> [FEDERATION-DESIGN.md](FEDERATION-DESIGN.md) and stands on [FEDERATION-PEOPLE-DESIGN.md](FEDERATION-PEOPLE-DESIGN.md),
> and uses their marks, which describe commit `6d2024f`, before it: **New** did not exist, **Modify** existed and
> changed. The code is in `offers.ts`, `references.ts` and `sealing.ts` of `src/server/federation/`, and the level in
> `src/server/classification.ts` and `src/server/share.ts`. What building it changed is in
> [section 14](#14-what-building-it-changed). How it is used: [FEDERATION.md](FEDERATION.md#sharing-with-another-instance).

Somebody of one instance (the **host**) shares a document or a folder with a person of another one (their **home**).
It appears in **Compartidos conmigo** at home, and opens on the host. The document never leaves the host: neither
the home nor the Hub gets it.

It aims at that and is not a certification nor a statement of conformity with any standard it mentions.

## 1. What it does and what it does not

| It does                                                                | It does not                                                      |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Share with somebody of another instance who has never been in this one | Show the people of an instance to another, nor say if one exists |
| Tell them at home, in the bell and in **Compartidos conmigo**          | Keep the document, its text or its index anywhere else           |
| Take it back: the next read is refused                                 | Take back what they already read, downloaded or copied           |
| Let each level of classification say no to other instances             | Let anybody take out what is **Restringido**                     |
| Hide from the Hub what is shared and with whom                         | Let the Hub share, read or list what is shared                   |
| Work for reading and for editing, Office included                      | Share with a whole organization of another instance              |

## 2. What there is today

After Phase 7 a guest is an ordinary, limited account of the host, so most of this phase already works: whoever
has been in B once is in its list of people, and what is shared with them opens like with anybody.

| Part                         | Where                                                                | For this phase                                                                           |
| ---------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Sharing, reading and editing | `src/server/share.ts`                                                | Reused. The right is looked up on every read                                             |
| Links to files, one hour     | `src/server/file-links.ts`, `src/routes/api/files/$id.ts`            | Reused. Those of a guest name them, and are asked again on each use                      |
| Office                       | `officeTokenStillGranted` in `src/server/office.ts`                  | Reused. The editor and its files are the host's, and only the browser reaches both       |
| Classification               | `src/domain/classification.ts`, `src/server/classification.ts`       | **Modify**: one more thing that a level allows or not                                    |
| Who may share                | `notes.share`, through `sharer` in `src/server/share-access.ts`      | **Modify**: sharing with people of another instance asks for a permission of its own     |
| What is shared with me       | `sharedWith` in `share.ts`, `src/components/share/ShareScreens.tsx`  | **Modify**: also what is on other instances                                              |
| Letters between instances    | `federation_letter`, `src/server/federation/peers.ts`                | **Modify**: two more kinds. The Hub carries them signed, and keeps them until they go    |
| Going to another instance    | `setOut`, `depart` and `arrive` in `src/server/federation/visits.ts` | **Modify**: come back to a document, and bring what was offered                          |
| Encryption for an instance   | —                                                                    | **New**. `jose`, already a dependency, has it (`ECDH-ES` with X25519 and AES-256 in GCM) |

What is missing is, then: sharing with **who has never come in**, seeing it **at home**, and a **classification**
that knows the difference between inside and outside.

## 3. Where a document is read

From the browser of the person to the host, with the session of Phase 7.

The general design also had a second way: when the browser does not reach the host, the Hub would pass the document
through itself without keeping it. **This phase leaves it out**:

- Without reaching the host the person cannot sign in to it either. Relaying the document would need relaying
  the sign-in too, and then whoever holds the Hub could enter as anybody.
- The Hub would see documents. That it never does is what the whole design promises, and a light Hub has not even
  the parts for it.
- An institution that wants to be read from outside has known ways to publish its address, or a VPN.

So no server calls another one, there is no new open port, and no new address that a server may be tricked into
calling.

## 4. Sharing with somebody who has not come in

```mermaid
sequenceDiagram
  autonumber
  participant O as Owner, in B
  participant B as Host B
  participant H as Hub
  participant A as Home A
  participant P as Person, in A
  O->>B: Share with "ana.perez" of Sede A
  B->>B: May they share outside? Does its class allow it?
  B->>H: Offer, signed by B and sealed for A
  H->>A: The same, unopened
  A->>A: Who is "ana.perez"? May they go to B?
  A->>P: "Beatriz, of Sede B, shares «Contrato» with you"
  P->>B: Open
  B->>A: Sign-in of Phase 7, through the browser
  A->>B: Token: who they are, and which offers of B they have
  B->>B: Same instance, offer waiting: the right is theirs
  B->>P: The document
  B->>O: "Ana Pérez · Sede A can already open it"
```

- **The owner writes the user that the person has there**, that they know as they know an email. B does not have
  the list of the people of A, and does not get it.
- **B never learns whether that user exists.** A does not answer that. The owner sees **Enviado**, and later the
  real name of whoever took it, so a mistake when writing shows. An offer that nobody took ends after 30 days.
- **Only A says who the offer was for.** The token of Phase 7 carries the offers of B that this person has (20 at
  most). B gives each one only once, and only to somebody of the instance it was sent to. A link that is forwarded
  gives nothing: there is no secret in it.
- **Whoever is new still waits for the administrators of B**, if B approves its guests. Being offered a document does
  not skip that, and they are told that somebody is waiting.
- Whoever has already been in B is chosen from the ordinary list. The right is theirs at once, and the letter only
  tells them, by the `sub` that A knows.

### 4.1 What travels

Two kinds of letter (**New**), by the way of the endings: in the heartbeat, and again until the other side
answers that it has it.

| Letter         | From | Carries                                                                              | Who can read it                  |
| -------------- | ---- | ------------------------------------------------------------------------------------ | -------------------------------- |
| **Offer**      | Host | Its id; and sealed: the user or the `sub`, the title, who shares, document or folder | The id, the Hub. The rest only A |
| **Withdrawal** | Host | The id of the offer                                                                  | The Hub too                      |

The offer is encrypted for A and the result signed by B: A knows that B wrote it, and the Hub sees which two
instances write to each other, when, and the size. The key to encrypt for an instance goes in its card, which is
signed. Its private half comes from the key of the instance with HKDF, so there is no other file to keep, it
changes with that key, and it is not in the database nor in the backups.

An instance of Phase 7 has no such key in its card: it is not offered in the screen, and it is told why.

Measured with `jose` 6.2.9: a title of 40 letters makes a letter of 1,154 characters, and one of 120, the most that
is sent, between 1,509 and 1,936. The limit of today, 2,000, is enough.

## 5. At home

**Compartidos conmigo** gets a tab for each instance: title, who shares it, and since when. Opening goes to the
host, signs in without asking if it can, and ends in the document and not in the desktop. The way back only
takes the id of an offer or of a share, never an address, so it cannot send anybody somewhere else.

- It is **a reference, not a right**. Whether it opens is said by the host, on every read. If the reference is still
  there after it was taken back, it opens nothing.
- The person can take one out of their list, or stop receiving from an instance. B is not told.
- It is not searched, indexed nor given to MCP. Only its title is at home, as it was when it was shared.
- They need to be able to go: `federation.travel`, and A has accepted that its people go to B. If not, A tells
  nobody, and notes in its record that something came for a user it does not know, without the name.

## 6. Who may share outside, and what

**A permission**, `federation.share` (**Compartir con otras instancias**, **New**), besides `notes.share`. No role has it
at first. Without it people of other instances do not show in the list of whom to share with, and `writeShare`
refuses to add them, by any way: the screens, the chat or MCP. Taking away is always possible.

**The classification.** What a level allows gets one more line, **Otras instancias**:

| Level        | At first | Can be changed     |
| ------------ | -------- | ------------------ |
| Público      | Yes      | Yes                |
| Interno      | Yes      | Yes                |
| Confidencial | No       | Yes                |
| Restringido  | No       | **No, for anyone** |

- It is looked up **on every read**, like the others, and not only when sharing: classifying a folder takes it from
  the guests at once, by whichever way they had it, a workspace or an organization included.
- In a shared folder, what they may not see does not show, nor is it counted.
- A policy of the Hub can close it, as it closes the others, and never open it.
- The setting saved before this does not have that line. It takes what the table says, and nothing else of it
  changes: today `parsePolicy` discards a setting with something missing.

**What they get** is what the owner chooses, reading or editing, below their role: at first the role of the guests
only reads and downloads. Never to administer it, nor to share it on. Downloading follows the level and the role,
as with anybody. There is no button to keep a copy at home: whoever may download has that one.

## 7. How it ends

| Who ends it                                       | What happens                                                                             | When                                        |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------- |
| The owner takes it back, or its date comes        | The next read is refused, and the links to files with it. The reference goes from home   | At once. The reference, in some two minutes |
| It is classified, deleted, or loses its owner     | The same                                                                                 | At once                                     |
| Whoever shared it loses the permission to do it   | What was given stays, as today inside an instance. Offers that nobody took are of no use | At once                                     |
| The person leaves A, or stops going to B          | Their visits end, as in Phase 7. The references go with the account                      | In some two minutes, 8 hours at most        |
| B stops taking people of A, or the Hub parts them | Nobody of A comes in. The rights are kept in case they come back, and shown to the owner | As in Phase 7                               |
| Nobody takes an offer                             | It ends, and the owner sees it                                                           | 30 days                                     |

Withdrawals are not written by each part that takes a right away, which one day would be forgotten: before each
heartbeat B looks for the offers whose right is no longer there. It is what Phase 7 does with who left.

## 8. Data

`0095_federation_reference.sql`. Two new tables and changes in tables of the federation.

| Table                         | Side | Holds                                                                                                                             |
| ----------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------- |
| `federation_offer`            | Host | Share, instance, user as it was written until it is taken, who sent it, date, state: sent, taken, withdrawn or ended; who took it |
| `federation_remote_reference` | Home | Person, instance, id of the offer, title, who shares it, document or folder, when; whether they took it out                       |
| `federation_remote_stop`      | Home | Person and instance they want nothing more from                                                                                   |
| `federation_letter`           | Both | **Modify**: the two new kinds, and of which offer                                                                                 |

- The Hub keeps nothing new. The letters on their way are in `federation_post`, sealed, until they are handed over.
- A share exists from the offer, with nobody in it: closing it, or deleting the document, ends its offers.
- Limits: 50 offers waiting for each owner, 20 references not opened for each person and instance. What
  passes them is refused, and in the second case A does not say so to B.
- The copy of personal data has what was shared with them from outside, and their offers.
- On both sides the record says offered, received, taken and withdrawn, with the id of the offer as correlation and
  never the title.

## 9. Screens

- **Compartir**: below the people, **Alguien de otra instancia**: which one, and their user there. Those sent show
  with their state and **Retirar**.
- **Compartidos conmigo**: what is on other instances, a tab for each one.
- **The bell**: at home, that somebody shared something; at the host, that somebody took it.
- **Seguridad → Clasificación**: the line **Otras instancias**, with **Restringido** fixed.
- **Federación → Personas de otras instancias**: for each instance, how many things are shared with its people. Numbers,
  not titles: administering is not reading.

A light Hub receives references, as its people can go to a node. It offers nothing, since it has no documents.

## 10. Threats

| Threat                                               | What stops it                                                                                                    | What remains                                                                           |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| The Hub reads what is shared, or with whom           | Offers are sealed with a key that comes in a signed card                                                         | It sees which instances write to each other, when, and how much                        |
| The Hub invents or changes an offer                  | Signature of the host, with the key that an administrator compared                                               | —                                                                                      |
| The Hub keeps an offer or a withdrawal               | The right is at the host and does not wait for letters                                                           | A reference that arrives late, or that opens nothing                                   |
| **The home is taken**                                | Only what was offered to its people, below the limit of the guests; the host closes them all at once             | Whoever holds A takes any offer sent to A. It is what accepting A means                |
| Finding out who works at another instance            | The same answer for a user that exists and for one that does not                                                 | The owner knows it when somebody opens it, which is the purpose                        |
| Offering to the wrong person                         | The owner is told the real name when it is taken; it can have a date                                             | What that person read before it was withdrawn                                          |
| Filling somebody with false or unwanted offers       | Only from instances that A accepted; limits; the person can stop them; the origin is always beside the name      | A few, from an accepted instance                                                       |
| A title made to deceive                              | It is text, 120 letters at most, with the origin beside it; it only opens at the address in the card of the host | The same as a false title inside an instance                                           |
| Sending the person to another address after entering | Only an id is remembered, and the host looks for it among what is theirs                                         | —                                                                                      |
| Taking an offer of somebody else                     | It has to come in a token of the instance it was sent to, and it is given once                                   | —                                                                                      |
| Something classified goes out                        | Looked up on every read, by every way; **Restringido** never                                                     | What nobody classified is **Interno**, and goes out unless the administrator closes it |
| Sharing on                                           | Guests have neither `notes.share` nor public links                                                               | Copying what is on the screen                                                          |
| Staying after it was withdrawn                       | Every read asks; the links of a guest name them                                                                  | An Office document already open, until its editor asks again                           |
| Personal data in another organization                | Only a title and a name, to somebody chosen; a permission that nobody has at first                               | The institutions settle who answers for it, as in decision D8                          |

## 11. Tests

On the bench of A, B and C, in a browser, and on PGLite for each refusal. It is accepted when:

1. Somebody of A who was never in B gets an offer, opens it with their account and ends in the document. The owner
   sees their name.
2. An offer for a user that does not exist and one for a user that does look the same from B: same answer, same time
   and same letters back.
3. Withdrawn, the next read is refused: the tree, the text, a link to the file that was already open, the download,
   the comments, the graph, Office. The same after classifying its folder.
4. Of a shared folder with something of each level inside, a guest gets only what each one allows, by the direct
   share, by an organization and by a workspace.
5. **Restringido** cannot be opened to others from the screen, from a policy, nor by writing the setting.
6. A guest of C, or another one of A without that offer, does not take it. Nor does the same one twice.
7. Without `federation.share`, nobody of another instance can be added: from the screen, the chat, MCP nor with their
   id written by hand.
8. The critical test of storage of the general design, with 500 shares in use: **no mark of a title, user or text in
   the Hub**. The exception that the general design foresaw is not needed.
9. With the Hub stopped, what was shared goes on opening; what is withdrawn stops.
10. A setting of classification from before keeps all it said.
11. An instance of Phase 7 and one of Phase 8 go on together: no offers between them, and signing in as before.
12. Without federation there is no button, permission, row nor line.

## 12. Decisions for the owner

| #   | Question                                                | Recommendation                                                                                                               |
| --- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| G1  | Read straight from the host, and never through the Hub? | Yes. The price: whoever does not reach the address of the host cannot open it                                                |
| G2  | How is somebody chosen who has never come in?           | By writing their user there, without being told whether it exists. A list of people would be easier, and give everybody away |
| G3  | A permission of its own to share outside?               | Yes, and nobody has it at first                                                                                              |
| G4  | Which levels go out?                                    | Público and Interno; Confidencial if the administrator opens it; Restringido never                                           |
| G5  | Is the title told at home?                              | Yes, sealed so that the Hub does not see it. Without it the person gets "somebody shared something"                          |
| G6  | Does an offer skip the approval of a new person?        | No. The administrators of the host decide who comes in, and whoever shares, what they see                                    |
| G7  | A button to keep a copy at home?                        | No. Whoever may download already can, and it stays in the record                                                             |

## 13. In which order

1. Classification with **Otras instancias**, and the permission, tested by every way that leads to a document. It already
   counts for the guests there are. A commit of its own, that changes nothing for who is not one.
2. The key to seal, offers and withdrawals, with their record.
3. The references at home, the way back to the document, and taking an offer.
4. Screens, notices, and the bench.

The general design estimated XL. Without passing documents through the Hub, and with Office already working, it is
**L**. The most delicate part is the first: more than forty files ask about shares, and one that forgets to look at the
level would show what should not be seen. That is why test 4 goes through every one of them.

## 14. What building it changed

- **An offer has no access of its own.** What it gives is that of the share, like for anybody else in it. Two levels in
  one share would need another screen.
- **What is given to somebody who was there already is found, not told by who gives it**, as the withdrawals are: before
  each contact B looks for what its guests have and their instance has not heard. So the chat and MCP count too.
- **A level that closes and opens again** brings the reference back for whoever had taken it. An offer that nobody had
  taken ends, and is sent again by hand.
- **What is sealed carries a mark** of who sends it and of which offer. Without it, somebody who got hold of a letter could
  sign the same sealed part as theirs.
- **A reference that is withdrawn leaves its number for 31 days**, without title nor name, so that an old letter handed over
  again does not bring it back. A letter older than 30 days is not believed.
- **A letter sealed for a key that has just changed** is not answered, and goes again sealed for the new one.
- **A title** has 120 letters or 300 bytes, whichever comes first, so that a letter fits whatever its alphabet: about 100
  Chinese characters.
- **The administrators of the system may share outside** without anybody giving it to them, as they may go to other
  instances: their role has every permission and cannot lose one.
- **The policy of a Hub that closes Otras instancias** needs the node to be of this phase. One of Phase 7 answers that it
  does not support that rule.
- **Saving the share takes out only whom the dialog knew.** Somebody may take an offer while it is open, and saving it
  would have removed them.
- **Whoever is in B with an account of B** and opens an offer is asked before leaving it for the one of A.
