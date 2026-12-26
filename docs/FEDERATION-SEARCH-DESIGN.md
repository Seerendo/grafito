# Search between instances: design of Phase 9

> **Status: built (2026-12-25), with the recommendations H1 to H7.** What was found on the way, and what was done
> otherwise, is in [section 13](#13-what-was-built). It follows [FEDERATION-DESIGN.md](FEDERATION-DESIGN.md) and stands on
> [FEDERATION-PEOPLE-DESIGN.md](FEDERATION-PEOPLE-DESIGN.md) and [FEDERATION-SHARING-DESIGN.md](FEDERATION-SHARING-DESIGN.md).
> Its marks describe commit `4161fb2`, before this phase: **New** did not exist, **Modify** existed and changed.

Somebody of one instance (their **home**) looks for words in what they may already read at another one (the **host**),
without leaving the search of their home. The host answers their browser. Neither the home nor the Hub gets the
words or the results.

It aims at that and is not a certification nor a statement of conformity with any standard it mentions.

## 1. What it does and what it does not

| It does                                                             | It does not                                                      |
| ------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Search, at the hosts where the person has been, what they may read  | Find what nobody shared with them, nor say that it exists        |
| Ask only the instances the person chooses, when they ask for it     | Send what somebody types to other institutions by itself         |
| Show each result under its instance, and which ones did not answer  | Mix the results of several engines in one order                  |
| Open the result at the host, in its document                        | Copy, index or keep anything of the host at home or in the Hub   |
| Work with the Hub stopped, as long as an introduction lasts (a day) | Let the administrators of the Hub search the documents of a node |
| Leave in the record who searched and from where, without the words  | Join the graphs of several instances, or give anything to agents |

Agents (MCP) are Phase 10, with a design of their own.

## 2. What there is today

| Part                        | Where                                                       | For this phase                                                                                                    |
| --------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Search of the content       | `queryContent` in `src/server/index/query.ts`, over Grafeno | Reused                                                                                                            |
| What others share, searched | `searchDocuments` in `src/server/admin.functions.ts`        | **Modify**: it loses results ([2.1](#21-what-is-lost-today)), and moves to a function that the new door calls too |
| What somebody may read      | `readableShared` in `src/server/share.ts`                   | Reused. It already asks **Otras instancias** for a guest, on every search                                         |
| Content that is not indexed | **Buscar en el contenido**, of each level                   | Reused: the host decides what its index holds                                                                     |
| Who somebody is, signed     | `depart` and `arrive` in `src/server/federation/visits.ts`  | The same checks, for a **pass** that only searches (**New**)                                                      |
| The card of an instance     | `cardSchema` in `src/domain/federation/people.ts`           | **Modify**: it says that it can be searched. An instance of before ignores it                                     |
| Opening something there     | `/federation/to`, by the id of an offer                     | **Modify**: also by the ids of a share and a document                                                             |
| The search box              | `src/components/vault/CommandPalette.tsx`                   | **Modify**: a tab for each instance                                                                               |
| What a page may call        | `connect-src 'self'` in `src/lib/security-headers.ts`       | **Modify**: also the addresses of the instances where its people may go                                           |

### 2.1 What is lost today

`searchDocuments` asks for the 40 best matches of the whole vault of whoever shares, and then keeps those that the
person may read. If the owner has many documents with those words, what was shared may not be among the 40.

Measured with Grafeno 0.10.1, on a vault of 5,000 documents that all have the word, 20 of them shared:

| Matches asked for | Of the 20 shared, found | Time  |
| ----------------- | ----------------------- | ----- |
| 40, as today      | **0**                   | 10 ms |
| 5,000             | 20                      | 32 ms |

It happens inside a single instance too, so it is corrected first and by itself, whatever is decided about the rest.
`findWithin`, that already does it for a search inside some folders, is the way: when the best matches are not all there
are, the others are asked for before choosing.

## 3. Who asks whom

Three ways were compared.

| Way                                               | Who sees the words and the results | With the Hub stopped | Verdict                                                                                                   |
| ------------------------------------------------- | ---------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------- |
| Through the Hub, sealed as the letters of Phase 8 | The home and the host              | No                   | No: pieces of documents would leave the host for the server of the home, which Phase 8 promised not to do |
| **The browser of the person asks each host**      | **The host, and the person**       | **Yes**              | **Recommended**                                                                                           |
| A tab opens the search of the host                | The host, and the person           | Yes                  | What is left when the browser may not ask                                                                 |

```mermaid
sequenceDiagram
  autonumber
  participant P as Browser of Ana
  participant A as Home A
  participant B as Host B
  P->>A: I want to search in B
  A->>A: May she go to B? Has she been there?
  A->>P: Pass signed by A: only to search, only B, 5 minutes
  P->>B: Pass and words, straight to B
  B->>B: Signature, accepted instance, admitted person
  B->>B: Search only in what she may read now
  B->>P: Titles, pieces of text, share and document
  P->>B: Opens one: sign-in of Phase 7, and the document
```

No server calls another one, and there is no new port nor an address that a server may be tricked into calling.

### 3.1 The pass

A statement signed by the home, as the token of Phase 7 and with a type of its own, so that neither is taken for the
other. It has the two instances, the `sub` of the person, a number, when it was given and until when, and whether a
second factor was used. **It has neither the name nor the words.**

- It lives **5 minutes** and serves for several searches at one host. It is kept in the memory of the page and nowhere
  else.
- It opens no session: no cookie, no account, no document. With it, the only thing that can be asked is a search.
- It is only given to who has `federation.travel`, for an instance where their administrator lets people go, and where
  they have **already been**. Whoever never went has nothing there to search.
- The host does the checks of `arrive`, on **every search**: that instance is accepted and introduced, the person is
  admitted and not closed, nobody ended their visits after the pass was given, and the second factor, if it asks for it.
- It does not lengthen a visit, nor takes offers. What was offered and never opened is not searched.

Measured with `jose`, already a dependency: 608 characters; 0.10 ms to sign and 0.16 ms to check.

### 3.2 The door of the host

`POST /api/federation/search` (**New**). The pass goes in the `Authorization` header and the words in the body: never in
the address, which proxies write down.

- It answers a browser only when the page is at the address of the card of the instance that signed the pass. No
  cookies are asked for nor accepted, so there is nothing for another page to use.
- The answer is `no-store`, with a strict shape: 20 results at most, a title, the kind, up to 3 pieces of text for each
  one, and the ids of the share and the document. Anything else is dropped by the browser of the home.
- Any refusal is the same answer, without saying which check failed.
- A light Hub has no documents and does not have this door.

### 3.3 When the browser may not ask

Chrome asks the person before a **public** page may talk to a machine of the **local network**. Checked with Chrome 159:
from a page on the internet to a Grafito at `localhost`, the request does not leave without that permission, and works
with it. Between two addresses of the same kind nothing is asked.

| Home          | Host              | What happens                                               |
| ------------- | ----------------- | ---------------------------------------------------------- |
| Internet      | Internet          | Works                                                      |
| Local network | Internet          | Works                                                      |
| Local network | Local network     | Works, if the browser reaches it                           |
| Internet      | **Local network** | Chrome asks once for that home. If not allowed, no results |

Tried: `localhost` to `localhost`, and from the internet to `localhost`, which stands here for the last row. The rest
follows from that rule and has to be tried with two machines, as Firefox and Safari have. When a host cannot be asked, its tab says so and offers **Abrir** the instance, to search there.
The words are not put in that address, since they would stay in the history of the browser.

## 4. What the person sees

The search box gets **a tab for each instance**, like **Compartidos conmigo**: **Esta instancia**, one for each host where
they have been and that can be searched, and **Todas** when there are two or more.

- It always opens in **Esta instancia**, and works as today, while typing.
- **In another tab nothing is sent until they press Enter** or the button. Before the first time, a line says it:
  "Lo que busques aquí lo recibe «Servidor»".
- In **Todas** each instance has its part, in the order of the tabs, and they fill as they answer. There is no common order:
  the scores of two engines are not comparable, and the general design proposed mixing them by position. With the
  origin in sight, parts are easier to understand.
- Each one says what happened: results, none, did not answer in 8 seconds, cannot be asked from this browser, its search
  is not available, or has to update.
- Choosing a result opens it at the host, in its document, in another tab. The host looks for the document again among
  what is theirs, by the same way that Phase 8 opens an offer.

Without federation, or without having been anywhere, there are no tabs.

## 5. What the host searches

What that person would find if they entered and searched there: what is shared with them, by any way, and what is of
their own. Nothing is decided in the new door: the rights are those of `readableShared`, on every search.

- **A level closed to other instances is not found**, nor counted, and **Restringido** never is.
- A level that does not allow **Buscar en el contenido** is as today: the host has no text of it to find.
- It is not said how many matches there were that they may not read.
- A result is not an opening: it is not in the accesses of the document, as today.

Each vault that shares something is a question to Grafeno. Measured, with 200 documents in each one:

| Vaults | One after another, as today | 8 at once |
| ------ | --------------------------- | --------- |
| 1      | 6 ms                        | 5 ms      |
| 10     | 47 ms                       | 14 ms     |
| 50     | 220 ms                      | 48 ms     |

So they are asked 8 at once, and what is not ready in 5 seconds is left out and said.

## 6. Limits

| What                                 | Limit                                                   |
| ------------------------------------ | ------------------------------------------------------- |
| Words                                | 2 to 80 characters, as today                            |
| Searches of a person at a host       | 30 a minute                                             |
| Searches at once for one instance    | 4. The others are told to try again                     |
| Body of a question, and of an answer | 4 KB and 64 KB. The browser stops reading at the second |
| Instances in **Todas**               | 20, 6 at once                                           |

They are counted in Redis when there is one, so that they hold with several replicas, and in memory when there is not.

## 7. What is kept

| Where       | What                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------- |
| The Hub     | Nothing. It does not know that somebody searched                                               |
| The home    | In its record, that a pass for that instance was given to that person                          |
| The host    | In its record, one line for each pass, the first time it is used: who, and from which instance |
| The browser | Nothing after the box is closed. Neither the words nor the results are stored                  |

**The words are not in any record, on any side**, nor in what the servers log. `federation_nonce`, that exists, holds the
number of the pass until it ends, and is what tells the first use.

The migration (**New**) is one column in `federation_peer`: whether that instance can be searched, from its card.

`federation.graph.query`, that the general design kept for this phase, is **withdrawn from it**: it would have let the Hub
ask for the content of a node.

## 8. Permissions

No new one is needed. At home, `federation.travel`. At the host, the limited role of its guests, that already reads.
Searching gives nothing that they could not see by entering.

The administrators of the host have what they had: not taking people of an instance, closing somebody, or closing a level
to others. A switch only for search would suggest that without it something is hidden, when it can be read by entering.

## 9. Threats

| Threat                                                   | What stops it                                                                                             | What remains                                                                                                |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **What somebody types reaches another institution**      | Nothing is sent while typing, nor outside the chosen tab; they are told who gets it; it is not recorded   | The host sees what is asked of it. A dishonest one can keep it                                              |
| The Hub learns what is searched, or by whom              | It takes no part                                                                                          | —                                                                                                           |
| The Hub sends the searches to another address            | The address comes in a card signed by the host, with the key that an administrator compared               | —                                                                                                           |
| **The home is taken**                                    | Only its people, admitted, and what each one may read; the host closes them all at once                   | It can make passes and search as any of them. It could already enter as them; it is what accepting it means |
| A stolen pass                                            | 5 minutes, one host, only searching; a page elsewhere gets no answer from the browser                     | Whoever has it, outside a browser, may search as that person until it ends                                  |
| A hostile page uses the person's visits                  | No cookies; only from the address of the home                                                             | —                                                                                                           |
| Injected code in a page of the home                      | The rules of the page only add the addresses of accepted instances                                        | It could search as the person, as it could already read what they read at home                              |
| A host answers with something harmful                    | Strict shape, 64 KB, text and never HTML, the origin always in sight; it opens at the address of the card | A false title, as inside an instance                                                                        |
| A slow or dead host                                      | 8 seconds, and the others do not wait for it                                                              | Its part is missing, and it is said                                                                         |
| Finding out what there is by guessing words              | Only what they may read is found and counted; limits                                                      | The time of the answer may change with what the owner has. It is so today, inside an instance               |
| Loading a host with searches                             | Limits by person and by instance, and 5 seconds                                                           | A few searches a minute, from an accepted instance                                                          |
| Something classified appears in a result                 | Looked up on every search, by the function that opens the shared tree                                     | What nobody classified is **Interno**, and goes out unless the administrator closes it                      |
| Searching after the right was withdrawn                  | The host looks it up on every search                                                                      | When it is the home that lets somebody go, until its letter arrives: 5 minutes at most                      |
| The host learns the address of the person on the network | —                                                                                                         | It gets it, as when they enter                                                                              |

## 10. Tests

On the bench of A, B and C, in a browser, and on PGLite for each refusal. It is accepted when:

1. Somebody of A finds a word that is only in a document shared with them at B, and opens it in that document.
2. With 5,000 documents with that word and 20 shared, they find those that they may read, inside an instance too.
3. Of a folder with the four levels, given to the person, by an organization and by a workspace, only what each one lets out
   is found.
4. A word that is only in what they may not read gives the same answer as one that is nowhere.
5. Typing in **Esta instancia** sends nothing to B; nor does typing in the tab of B without asking for it. It is looked at in
   the requests of the browser.
6. **The Hub and A have no mark** of the words nor of the results: database, Redis, logs and temporary folders. The record of
   B has no words either.
7. A pass of another key, instance or type, one that has ended, and the token of Phase 7 used as a pass, are refused with the
   same answer; and a pass does not open a session.
8. Withdrawn, classified, closed, or with B not taking people of A: the next search finds nothing, with a pass given before.
9. From a page at another address the browser gets no answer, also with a good pass.
10. With the Hub stopped it goes on. With C stopped, B answers and C is said not to have.
11. A host that answers with HTML, with more than 64 KB, or never, does no harm to the page.
12. From a public page to a host on the local network: without the permission of Chrome it is told and **Abrir** is offered; with
    it, it works.
13. An instance of Phase 8 and one of Phase 9 go on together, and the first one has no tab.
14. Without federation the search, the headers of the page and its requests are those of before.

## 11. In which order

1. Correct what search loses today, for everybody. A commit of its own, useful without the rest.
2. The pass, the door and their refusals, on PGLite.
3. The card, the address in the rules of the page, and opening by share and document.
4. The tabs, their states, and the bench.

It is **M**: the rights, the index and the sign-in are there. The most delicate part is the third: it is the first time
that a page of Grafito talks to another address, and only to those that an administrator accepted.

## 12. Decisions for the owner

| #   | Question                                             | Recommendation                                                                                                                    |
| --- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| H1  | Does the browser ask each host, and not the servers? | Yes. The price: a home on the internet needs a permission of Chrome to search a host on a local network                           |
| H2  | When are the words sent?                             | Only in the chosen tab, and with Enter. Searching everywhere while typing would tell every institution what each person looks for |
| H3  | A tab for each instance, or a single mixed list?     | Tabs, and **Todas** with a part for each one                                                                                      |
| H4  | Do pieces of the text show, or only the titles?      | Pieces too. Whoever sees them may already open the document, and without them it is not known why it was found                    |
| H5  | Does the host keep the words?                        | No, on any side. The record says who searched and from where, once for each pass                                                  |
| H6  | Can the administrators of the Hub search the nodes?  | No, not even by delegating it                                                                                                     |
| H7  | Correct what is lost today now, without waiting?     | Yes. It affects whoever searches what others share, with federation or without it                                                 |

## 13. What was built

| Part                     | Where                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------- |
| What is lost, corrected  | `searchShared` in `src/server/index/shared-search.ts`, and `src/server/index/query.ts` |
| Shapes and limits        | `src/domain/federation/search.ts`                                                      |
| The pass, given and read | `src/server/federation/search.ts`                                                      |
| The door                 | `src/server/federation/search-door.ts`, `src/routes/api/federation/search.ts`          |
| Who asks, in the browser | `src/app/search-elsewhere.ts`, `src/routes/api/federation/search-worker.ts`            |
| The tabs                 | `src/components/vault/SearchElsewhere.tsx`                                             |
| Opening what was found   | `openGoing` in `src/server/federation/visits.ts`, `/federation/open`                   |
| The column               | `migrations/0096_federation_search.sql`                                                |

Done otherwise:

- **The rules of the page do not change.** `connect-src` is still `'self'`. A worker asks, one for each question, and the
  response that brings its code has rules of its own: it may talk to the address of that instance and to nothing else. So
  code injected in a page still cannot send anything elsewhere by itself, and signing in, that does not load the page again,
  needs nothing. In Chrome 159 the permission for the local network works from a worker as from the page.
- It opens by `/federation/open`, that already did so for an offer, and not by `/federation/to`.
- **What the person has of their own at the host is not searched**, only what is shared with them there.
- The limit of a person is counted in Redis when there is one. The 4 at once of an instance are for each copy of the app.
- An instance of before has no tab. There is no state for "has to update", but one for an answer that is not understood.
- Without federation the box asks its own server once whether there are tabs, and shows none.
- In **Todas**, the tabs after the twentieth are not asked. The line that says who gets the words names those that are.

Tests: `tests/server/shared-search.test.ts` and `tests/server/federation/search.test.ts` on PGLite, and
`tests/federation/search.e2e.mjs` on the bench, with a search engine for each instance.

**Not tried yet:** a home on the internet and a host on a local network with two machines (only the permission, from a page on
the internet to `localhost`), Firefox and Safari.
