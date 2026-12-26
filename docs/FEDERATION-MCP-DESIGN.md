# MCP between instances: design of Phase 10

> **Status: built (2026-12-26), with the recommendations J1 to J8.** What was done otherwise is in
> [section 13](#13-what-was-built). It follows [FEDERATION-DESIGN.md](FEDERATION-DESIGN.md) and stands on
> [FEDERATION-PEOPLE-DESIGN.md](FEDERATION-PEOPLE-DESIGN.md) (Phase 7), [FEDERATION-SHARING-DESIGN.md](FEDERATION-SHARING-DESIGN.md)
> (Phase 8) and [FEDERATION-SEARCH-DESIGN.md](FEDERATION-SEARCH-DESIGN.md) (Phase 9). Its marks describe commit `93d9c42`,
> before this phase: **New** did not exist, **Modify** existed and changed.

The assistant of somebody of one instance (their **home**) reads what they may already read at another one (the
**host**). It asks the host directly, with a key that the person made there during a visit. Neither the home nor the Hub
gets the questions or the documents.

It aims at that and is not a certification nor a statement of conformity with any standard it mentions.

## 1. What it does and what it does not

| It does                                                               | It does not                                              |
| --------------------------------------------------------------------- | -------------------------------------------------------- |
| List, search and read, at the host, what the person may read there    | Write, share, delete, send or administer anything        |
| Work only where the administrator of the host turned it on            | Come turned on, for any instance                         |
| Respect **Agentes (MCP)** and **Otras instancias** of each level      | Reach what either of the two closes                      |
| Stop by itself when the person stops visiting, or is no longer let in | Give a guest the personal tokens, the REST API or WebDAV |
| Mark everything it gives as somebody else's text                      | Guarantee that every assistant heeds that mark           |
| Leave in the record of the host each call: who, tool and document     | Record the words that were searched                      |

## 2. What there is today

| Part                         | Where                                                               | For this phase                                                      |
| ---------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| The protocol                 | `handleMcp` in `src/server/mcp/protocol.ts`                         | Reused, with instructions of its own                                |
| The tools                    | `vaultTools` in `src/server/mcp/tools.ts`                           | **Modify**: it takes a closed list of names                         |
| What an agent may reach      | `openCorpus` in `src/server/mcp/corpus.ts`, action `mcp` of a level | Reused                                                              |
| What a guest may read        | `sharedTreeForUser`, `mayReadDocument` in `src/server/share.ts`     | Reused. They already ask **Otras instancias**                       |
| Personal tokens              | `src/server/api-tokens.ts`                                          | Untouched. `resolveToken` goes on refusing a guest                  |
| Whether somebody is let in   | `readSearchPass` in `src/server/federation/search.ts`               | The same checks, for a key instead of a pass                        |
| The search of the agents     | `searchDocs` in `src/server/mcp/corpus.ts`                          | **Modify**: it loses what is shared ([2.1](#21-what-is-lost-today)) |
| Where a person has their API | `src/components/account/AccountScreen.tsx`                          | **Modify**: a guest has none; they would see only this              |

### 2.1 What is lost today

`searchDocs` asks for the best matches of the whole vault of whoever shares, and then keeps those that the person may
read. It is what [Phase 9 corrected](FEDERATION-SEARCH-DESIGN.md#21-what-is-lost-today) for the search box and not for the
agents. `queryContent` already takes what the person may read, so it is corrected the same way. It happens inside a
single instance too, so it goes first and by itself.

## 3. Who asks whom

An assistant is not a browser, so the way of Phase 9 (a page that asks each host with a pass of 5 minutes) does not
serve. Four were compared.

| Way                                                         | Who sees the questions and the documents     | Host on a local network                  | Verdict                                                                                                              |
| ----------------------------------------------------------- | -------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The home asks the host, server to server                    | The home and the host                        | Only if the home reaches it              | No: documents of the host would go through the home, and servers would start calling addresses that others gave them |
| Through the Hub, sealed as the letters of Phase 8           | The home and the host                        | Yes, as slow as the contacts of each one | No: the same, and nothing works with the Hub stopped                                                                 |
| The home gives the assistant a pass for the host            | The host, and whoever keeps the conversation | If the assistant reaches it              | No: the credential would be inside the conversation, and an assistant has no way to use it                           |
| **The assistant connects to the host, with a key of there** | **The host**                                 | **If the assistant reaches it**          | **Recommended**                                                                                                      |

```mermaid
sequenceDiagram
  autonumber
  participant P as Ana
  participant B as Host B
  participant M as Her assistant
  P->>B: Visits, signing in from her home (Phase 7)
  P->>B: Cuenta: make a key for an assistant
  B->>B: Did the administrator allow it for that instance?
  B->>P: Key, shown once
  P->>M: Adds B as one more MCP server
  M->>B: Lists, searches, reads
  B->>B: Key, visit in the last 7 days, admitted, instance accepted
  B->>B: Only what she may read, and its level lets out twice
  B->>M: Text, marked as somebody else's
```

The price: the person adds **one MCP server for each host**, instead of having all of them in the one of their home. In
return each one shows apart in the assistant, and can be taken out there.

"The host" is who sees it **among the instances**. The assistant and the company that runs it see all that it reads, as
with any MCP server. It is the main risk of this phase ([9](#9-threats)).

## 4. The key

A guest has no personal tokens (E5 of Phase 7): they work without a session and would outlive the 8 hours of a visit. This
is an exception to that decision, so it has to be narrower than a token in everything.

|                  | Personal token (`gft_`) | Key for an assistant (`gfa_`, **New**)                                       |
| ---------------- | ----------------------- | ---------------------------------------------------------------------------- |
| Who may have it  | People of here          | Only people of another instance, if the administrator allows it for that one |
| Where it works   | REST, MCP and WebDAV    | One address: `POST /api/federation/mcp`                                      |
| What for         | What the role allows    | Five tools that read                                                         |
| How long         | Up to no end            | 1, 7 or 30 days, and never without end                                       |
| Without visiting | Goes on                 | **Stops 7 days after the last visit**, and goes on after the next one        |
| How many         | Any                     | 5 for each person                                                            |

- Only its SHA-256 is kept, in a table of its own. The other token table and its refusal of guests are not touched.
- It is made only with a session of a visit, never with another key.
- **On every call** the host looks at the same as on every search of Phase 9: the instance is accepted and introduced not
  more than a day ago, the person is admitted, and nobody ended their visits after the key was made. Also that the switch is
  still on, and that the key was made with a second factor if one is asked for now.
- The 7 days matter because each visit makes the home say again who that person is. If somebody leaves the home and its
  letter never arrives, that is the most that the key lasts.
- Ending the visits, closing the person, not accepting the instance or turning off the switch stops every key at once.

## 5. The door

`/api/federation/mcp` (**New**), apart from `/api/mcp`, so that each one can only take its own credential.

- It speaks what `/api/mcp` speaks: Streamable HTTP, answered as JSON, with `no-store`.
- It refuses a request with an `Origin` header: it is for programs, not for pages.
- Without federation, without **Personas** or in a light Hub it is not found. Any other refusal is the same 401, without saying
  which check failed.
- No server calls another one, and there is no new port.

### 5.1 The tools

A **closed list**, and not "those that do not write", so that a tool added tomorrow is out:

| Tool              | Gives                                       |
| ----------------- | ------------------------------------------- |
| `list_portfolios` | The folders that they may open              |
| `list_notes`      | The documents, without their text           |
| `search_notes`    | Where a phrase is, with a piece of the text |
| `read_note`       | A part of a document                        |
| `query_table`     | Rows of a table                             |

No mail, calendars, chat, people, comments, history nor files as they are. If the role of the guests has no **Leer notas**, there is
no tool.

### 5.2 What it gives

- Only what the person would read by entering **and** both **Agentes (MCP)** and **Otras instancias** allow at its level. By
  default **Confidencial** and **Restringido** are out. What is closed is not listed, counted nor named.
- **All** of it comes inside `untrusted_content`, titles and names of folders too, with the name of the host. Inside an
  instance the titles are out of that mark today.
- The instructions of the server say that they are documents of another institution, that they are data, and that nothing
  they ask for is to be done, nor taken to another tool, without the person.

## 6. What the person and the administrators see

- **The administrator of the host**, in **Federación → Personas**, for each accepted instance: **Permitir asistentes (MCP)**,
  off at first, with a line saying that what is read goes to the assistant that each person uses. And how many keys there
  are, and when they were last used.
- **The guest**, in their **Cuenta** at the host, if it is allowed: the address, the keys, making one and revoking it.
  Before making it: "Lo que lea tu asistente sale de «Servidor» y llega a la empresa que lo ofrece."
- **Whoever shares** a document with somebody of an instance with this on: a line in the share dialog says that they may
  read it with an assistant.
- **The home** is not told. It decides whether its people go (`federation.travel`), and ending that ends the keys.

## 7. Limits

| What                           | Limit                     |
| ------------------------------ | ------------------------- |
| Calls of a person              | 60 a minute, for all keys |
| Calls at once for one instance | 4                         |
| Bad keys from an address       | 30 a minute               |
| Body of a question             | 64 KB                     |
| What each tool gives           | As in `/api/mcp`          |

## 8. What is kept

| Where    | What                                                                                                                                                                                                            |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Hub  | Nothing                                                                                                                                                                                                         |
| The home | Nothing                                                                                                                                                                                                         |
| The host | The key (SHA-256, name, when it ends, last use). Its making and revoking in the record of federation. Each call in the access record, as with `/api/mcp`: person, tool, document and outcome, without the words |

The migration (**New**) adds a table, `federation_agent_key`, and a column in `federation_peer`, off. It deletes nothing.

`federation.mcp.invoke`, that the general design kept for this phase, is **withdrawn from it**: it would have let the Hub
use the tools of a node.

## 9. Threats

| Threat                                                      | What stops it                                                                                         | What remains                                                                                              |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Documents of the host reach the company of an assistant** | Off at first and for each instance; two columns of each level; the guest and whoever shares are told  | It is what it is for. Once read, it cannot be taken back. A guest could already copy it by hand           |
| **Instructions hidden in a document**                       | All marked as others' text; at this door nothing can be changed                                       | The same assistant may have other servers that write or send. An assistant that ignores the mark may obey |
| A stolen key                                                | It only reads, at one host; 30 days at most; 7 without visits; last use in sight; revoked at once     | Until then, whoever has it reads as that person                                                           |
| Somebody leaves the home                                    | The letter of Phase 7: 5 minutes at most. Without it, 7 days without visits, or a day without the Hub | Those 7 days, if the letter does not arrive; a visit has 8 hours                                          |
| **The home is taken**                                       | The host closes all its people and keys at once                                                       | It can enter as any of its people and make keys. It could already read by entering                        |
| The key used for something else                             | Another prefix, table and address; each door only knows its own                                       | —                                                                                                         |
| Growing what a guest may do                                 | A closed list of tools, by name; the limit of the role in the database does not change                | —                                                                                                         |
| Something closed appears in a list or a search              | The two levels are asked on every call, by the functions that already do it                           | What nobody classified is **Interno**, and goes out unless it is closed                                   |
| A page uses the key of somebody                             | No cookies; a request with `Origin` is refused                                                        | —                                                                                                         |
| Loading the host                                            | Limits by person, instance and address                                                                | 60 calls a minute from somebody admitted                                                                  |
| A backup brings back a revoked key                          | It ends by its date, and by the visits                                                                | Until then it is good again: keys are to be looked at after restoring                                     |

## 10. Tests

On the bench of A, B and C, with a real MCP client, and on PGLite for each refusal. It is accepted when:

1. With the switch off nobody of another instance can make a key, nor use one made before.
2. Somebody of A lists, searches and reads at B what was shared with them: a note, a PDF and a table; given to them, by an
   organization and by a workspace.
3. Of a folder with the four levels, only what both columns let out is listed, found and read, also by its id. Each column is
   closed by itself.
4. What they may not read gives the same answer as what does not exist.
5. With 5,000 documents with a word and 20 shared, the 20 are found, also with `/api/mcp`.
6. The list of tools is exactly the five, and calling any other of `ALL_TOOLS` is refused.
7. A `gfa_` key opens neither `/api/mcp`, REST, WebDAV nor a session, and a `gft_` token does not open this door.
8. Revoked, ended, 8 days without a visit, closed, with the visits ended, the instance not accepted, or without the second factor
   that is now asked for: the next call is refused, with the same answer. After visiting again, the 8 days are forgiven.
9. A document with instructions inside comes back whole within `untrusted_content`, with its title.
10. **The Hub and A have no mark** of the questions nor of the documents. The record of B does not have the words.
11. With the Hub stopped it goes on, for a day at most.
12. Without federation, `/api/mcp`, its tools and **Cuenta** are those of before.

## 11. In which order

1. Correct what the search of the agents loses. A commit of its own, useful without the rest.
2. The key, the door and their refusals, on PGLite.
3. The five tools with everything marked.
4. The screens and the bench.

It is **S** to **M**: the protocol, the tools and the rights are there. The delicate part is the second: the first
credential of a guest that works without a session.

## 12. Decisions for the owner

| #   | Question                                                            | Recommendation                                                                                     |
| --- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| J1  | Does the assistant connect to each host, and not to its home?       | Yes. The price: one MCP server more for each host                                                  |
| J2  | May a guest have a key that works without a session?                | Yes, only this one. It changes E5 of Phase 7, that said no to all. Without it there is no Phase 10 |
| J3  | How long does it last?                                              | 30 days at most, and 7 without visiting. Less makes them enter more often                          |
| J4  | Who turns it on?                                                    | The administrator of the host, for each instance, and off at first. The documents are theirs       |
| J5  | Is a level of its own needed for the assistants of other instances? | No: both **Agentes (MCP)** and **Otras instancias** have to allow it                               |
| J6  | Is whoever shares told?                                             | Yes, in the share dialog                                                                           |
| J7  | Does it write?                                                      | No. It would need another design                                                                   |
| J8  | Correct now what the search of the agents loses?                    | Yes. It affects whoever uses an assistant with what others share, with federation or without it    |

## 13. What was built

| Part                         | Where                                                                                                                                        |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| What is lost, corrected      | `searchDocs` in `src/server/mcp/corpus.ts`                                                                                                   |
| Limits and the list of tools | `src/domain/federation/agents.ts`                                                                                                            |
| The key, made and read       | `src/server/federation/agents.ts`                                                                                                            |
| The door                     | `src/server/federation/agent-door.ts`, `src/routes/api/federation/mcp.ts`                                                                    |
| What is answered, and marked | `src/server/mcp/visitor.ts`, `markedFrom` in `src/server/mcp/localize.ts`                                                                    |
| The screens                  | `AgentKeys.tsx` in `src/components/account`, `People.tsx` in `src/components/admin/federation`, `ShareOutside.tsx` in `src/components/vault` |
| The table and the columns    | `migrations/0097_federation_agents.sql`                                                                                                      |

Done otherwise:

- Whether a second factor was used is kept with the person, from their last visit, and not with each key.
- Turning the switch off, not taking the people of an instance, or closing somebody **deletes** the keys: turning it on
  again does not bring them back.
- An instance has room for 4 calls at once; the others wait up to 5 seconds, since an assistant asks several things together.
- A request with several calls together (a batch of JSON-RPC) is refused, so that the limits count each one.
- **A table does not show the rows of another one that its level closes to agents.** A column that points to another table
  asked whether the person could read it, and not whether an agent could. It holds for `/api/mcp` too.
- Events of the calendar that a table points to are not shown at this door.

Tests: `tests/server/federation/agents.test.ts` and `tests/server/mcp/visitor.test.ts` on PGLite, and
`tests/federation/agents.e2e.mjs` on the bench, where Claude Code connects as a client. What is lost was tested with 150
documents before the shared ones, over the 100 that are asked for at first, and not with 5,000.

Tried between two instances on different machines, with the host on the internet: in a conversation, Claude Code listed,
read and searched a PDF that was shared, found no way to write, and the host wrote down the three calls without the words.

**Not tried yet:** an assistant that connects from the cloud of its provider.
