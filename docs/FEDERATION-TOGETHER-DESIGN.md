# Chat, calendar and calls between instances: design of Phase 11

> **Status: the four parts are built (2026-12-26): hearing at home, chat, calendar and calls.** The number of K5 too. It is used as [FEDERATION.md](FEDERATION.md#talking-with-another-instance) says. It follows [FEDERATION-DESIGN.md](FEDERATION-DESIGN.md) and stands on
> [FEDERATION-PEOPLE-DESIGN.md](FEDERATION-PEOPLE-DESIGN.md) (Phase 7), [FEDERATION-SHARING-DESIGN.md](FEDERATION-SHARING-DESIGN.md)
> (Phase 8) and [FEDERATION-SEARCH-DESIGN.md](FEDERATION-SEARCH-DESIGN.md) (Phase 9). Its marks describe commit `c82b136`,
> before building it: **New** did not exist, **Modify** existed and would change.

Somebody of one instance (their **home**) writes to people of another one (the **host**), enters its calls and sees its
calendars. As with documents, each conversation, call and calendar lives at one host, and nothing is copied. What is
missing for that is mostly **hearing of it at home**.

It has four parts: hearing at home, chat, calendar and calls. The last three need the first one and not each other, so each
is approved, built and tested by itself.

It aims at that and is not a certification nor a statement of conformity with any standard it mentions.

## 1. What it does and what it does not

| It does                                                                          | It does not                                                        |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Tell somebody at home that they have messages, a call or an event at a host      | Bring the text of a message home, not even its first words         |
| Start a conversation, or share a calendar, with somebody who never came          | Say whether that person exists, nor list the people of an instance |
| Show the calendars shared at a host next to one's own                            | Keep a copy of them at home                                        |
| Let somebody of another instance into a call, from its notice or its link        | Carry a call through the home or the Hub, nor join two servers     |
| Work with the Hub stopped, for a day, except for the first contact with somebody | Make the server of one instance call another one                   |

## 2. What there is today

A guest is an account of the host, so much of this works already once the administrator of the host gives **Chat**,
**Calendario** or **Videollamadas** to the role of that instance. It was tried on a database in memory for this design:

| Somebody of another instance…                         | Today                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- |
| Is written to by somebody of the host who finds them  | Works                                                                           |
| Writes first to somebody who shares nothing with them | Refused, and neither does it say that they exist                                |
| Makes a group, of people whom they may find           | Works. **To be decided** (K6)                                                   |
| Is rung in a call, and enters                         | Works, with the host open in their browser                                      |
| Opens the link of a call without being invited        | Waits at the door until who runs it lets them in                                |
| Starts a call of their own                            | Works, with the capacity of the host. **To be decided** (K6)                    |
| Gets a calendar, to read or to edit                   | Works, **without asking for `federation.share`** ([6.2](#62-who-may-share-one)) |
| **Hears of any of it without having the host open**   | **No.** They get no email either (E4 of Phase 7)                                |
| **Is written to before coming for the first time**    | **No.** Only documents and folders can be offered                               |

| Part                       | Where                                                                                       | For this phase                                           |
| -------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Conversations and rights   | `src/server/chat.ts`                                                                        | Reused                                                   |
| End-to-end encryption      | `src/domain/chat-crypto.ts`, `src/server/chat-keys.ts`                                      | Reused ([5.2](#52-encryption))                           |
| Telling open browsers      | `src/server/live-hub.ts`                                                                    | Reused by the new door                                   |
| Who enters a call          | `enterCall` in `src/server/calls.ts`, passes in `src/server/livekit.ts`                     | Reused                                                   |
| Calendars and who has them | `src/server/calendar.ts`, `src/server/calendar-events.ts`                                   | **Modify**: the permission to share outside              |
| The browser asks a host    | `search.ts` and `search-door.ts` in `src/server/federation/`, `src/app/search-elsewhere.ts` | The pattern, with a pass of another type                 |
| Sealed letters             | `offers.ts` and `sealing.ts` in `src/server/federation/`                                    | The pattern, for the first contact                       |
| Arriving at a place        | `src/routes/federation/open.tsx`                                                            | **Modify**: also at a conversation, a calendar or a call |

## 3. Matrix, MLS or what there is

The general design asked to look at both before making anything of our own. They answer different questions: Matrix is how
servers exchange messages, and MLS ([RFC 9420](https://www.rfc-editor.org/rfc/rfc9420)) how a group agrees on its keys.

| Way                                           | For                                                                       | Against                                                                                                                                                                                                                                      | Verdict           |
| --------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **A Matrix server in each instance**          | A standard, with other clients, and conversations that live on both sides | Its servers call each other, and here none does (E1): nodes behind a NAT would be out. One more service and database, a second account of each person, a second set of rights, and the messages **copied** to every instance that takes part | No                |
| **MLS instead of the encryption there is**    | Leaving a group and recovering from a stolen key are better solved        | It says nothing of how messages travel nor of who is who, that each application must answer. It would replace an encryption that works for everybody, for a reason that is not federation                                                    | Not in this phase |
| **Each home keeps its side, through the Hub** | Everybody writes from their own home                                      | The Hub becomes a mail carrier: minutes for each message, and all the traffic of all. Two copies to put in order                                                                                                                             | No                |
| **The conversation lives at a host**          | One copy, one set of rights, the encryption there is, nothing new to run  | Whoever is of outside goes to the host to write, and has a conversation in each one                                                                                                                                                          | **Recommended**   |

Matrix itself still encrypts with Olm and Megolm, and calls its work on MLS an investigation: MLS wants its changes in one
order, that servers without a centre do not have ([Are We MLS Yet?](https://arewemlsyet.com/), looked at on 2026-12-26). With
a single host there is that order, so **moving to MLS later stays possible** and is worth its own design. There is an audited
implementation, [OpenMLS](https://github.com/openmls/openmls), in Rust; no audited one for browsers was found.

This choice is to be looked at again if institutions ask to talk with software that is not Grafito.

## 4. Hearing at home

The base of the rest. The browser of the person, with their home open, listens to the hosts that they chose.

```mermaid
sequenceDiagram
  autonumber
  participant P as Browser of Ana, at home A
  participant A as A (home)
  participant B as B (host)
  P->>A: A pass to listen to B
  A->>P: Signed, 5 minutes, only for that
  P->>B: What is there for me? (pass, last seen)
  Note over P,B: B answers at once if there is news, or after 25 seconds
  B->>P: 3 unread with Beatriz; a call is ringing
  P->>P: The bell and the call of home
  P->>B: Click: a visit, as in Phase 7, that ends in the conversation
```

### 4.1 Three ways of telling

| Way                                   | How soon          | Who learns something                                       | Verdict                                                     |
| ------------------------------------- | ----------------- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| Letters through the Hub, as an offer  | Up to two minutes | The Hub: when, and between which instances                 | Only for the **first contact**. A call rings for 45 seconds |
| The host tells the server of the home | At once           | The home                                                   | No: servers would call each other                           |
| **The browser listens to the host**   | **At once**       | **Nobody else.** The home knows that they listen, not what | **Recommended**                                             |

The price: it only works with Grafito open at home, and when that browser reaches the host. With everything closed there is no
notice, as there is none today for a guest.

### 4.2 The door

`POST /api/federation/news` (**New**), as the one of the search: from a worker, only for the origin of an accepted home,
without cookies, and with the same checks on every question (instance accepted and introduced, person admitted, nobody ended
their visits, second factor).

- **A pass of its own type.** The one of the search does not open this door, nor this one the search.
- A question waits for up to 25 seconds when there is nothing new. The host asks its database once at the start, and then its
  own notices wake it, as with an open browser of there.
- It gives, and nothing more (the calls and the calendars, with 11.3 and 11.4): for each conversation with something unread, its id, its name and how many; for each call that
  rings, its id, its name and who calls; and whether the calendars changed. **Never the text of a message**, encrypted or not.
- What they may not see any more is not in the answer, because it comes from `listConversations`, `listCalls` and
  `listCalendars`, that look at the rights each time.
- What was asked is not written down, and that somebody listens, once a day.
- Listening is **not** a visit: it gives no session and does not extend the 8 hours.

### 4.3 At home

- **It is chosen.** In **Cuenta → Otras instancias**, for each one: **Avisarme aquí**, off at first. Listening by itself would
  make browsers ask for permission to reach a local network, and tell each host when somebody is at their computer.
- One tab listens for all those that are open, and passes it to the others.
- The bell shows it with the name of the instance, and not the button of the chat, that opens the chat of here. What comes is text of others: it is shown as
  text, cut, and never as a link of its own.
- It is kept in memory, and goes when the tab closes.

## 5. Chat

### 5.1 The first contact

Beatriz, of B, writes to somebody of A who never came: **Chat → Nueva conversación → Alguien de otra instancia**, the instance and
the user that they have there, as in **Compartir**.

- It is an **invitation** (**New**), a letter sealed for A: who invites and to what. Only that. It has the rules of an offer: 30 days,
  limits of how many wait, taken back when wanted, and **B never learns whether that user exists**.
- Ana gets a notice at home. When she comes, and B admits her, the conversation is made, and not before. Until then there is
  nobody to encrypt for, so Beatriz cannot leave a message waiting, and is told so.
- Inviting asks for **Compartir con otras instancias** (`federation.share`), besides **Chat**.

### 5.2 Encryption

It is what there is: a key for each person, made in their browser, and one for each conversation, that changes when somebody
leaves. The channels of an organization are not encrypted end to end, for guests either.

- **A guest has another key, and another recovery code, for each host.** The screen says for which one it is.
- What it protects from: whoever reads the database or the backups of the host. **What it does not**: the host gives out the
  public keys and the page that encrypts, so whoever controls that server could put themselves in between. It is the same
  inside an instance. Between institutions it matters more, because the server is the other one's.
- It is reduced by comparing the **number of the conversation** by another means (K5, built apart, for every installation). It is made
  of the public keys and of the key in use (`conversationNumber` in `src/domain/chat-crypto.ts`). For it to mean something, each copy of
  a key now says who gave it, in a way that only one of the two could have written: one that nobody in the conversation vouches
  for is changed before the number is shown. What remains is the page: whoever changes it can show any number.

### 5.3 What stays where

Messages stay at the host, for as long as its retention says. Ana's institution has no copy, cannot search them nor hand them
over if it is asked to, and the screen says it when a conversation starts. When her access ends she no longer reads them, and
what she wrote stays with her name.

Documents attached in a conversation follow what Phase 8 decided: whoever is of another instance gets the message, and the document
only if it may go out.

## 6. Calendar

### 6.1 Two different things

| What                                           | How                                                                                                                                             | Verdict           |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Seeing at home a calendar shared at a host** | The browser asks B for the days on screen and draws them next to one's own                                                                      | **Recommended**   |
| **Being invited to one event, and answering**  | iCalendar and iTIP ([RFC 5546](https://www.rfc-editor.org/rfc/rfc5546)): a copy in the calendar of each one, with its changes and cancellations | Not in this phase |

The calendars of Grafito have **no attendees**: nobody is invited to an event, also inside an instance. That has to exist first,
and is not of federation. The calendars of mail accounts do have it, and invite by email people of any institution
(`src/server/mail/calendar.ts`), so there is a way today.

### 6.2 Who may share one

Sharing a calendar with somebody of another instance would ask for `federation.share`, as a document does; today it asks for nothing
more than **Calendario**. Those shared before stay, and are shown to whoever owns them with the name of the instance. Calendars
have no classification, so the dialog says what goes out: all of it, also what is written later.

The one of an organization is seen by its members, guests too, as its documents.

### 6.3 At home

- The door of [section 4](#42-the-door), with another question: from which day to which, two months at most. It answers with
  title, hours, place and whether it repeats, and not the description, that is read at the host.
- They show in **Calendario** as one more group, **Sede B**, that can be hidden, and are **only read**. Editing opens the host.
- Nothing is kept: with B not reachable, its group says so and the rest is seen. There are no reminders at home for them.
- **Añadir a mi calendario** makes a copy by hand, that does not follow the original, and says so.

## 7. Calls

### 7.1 Where a call is

At the host, always, with its LiveKit, its limits and its recordings. The browser of whoever comes from outside connects
**straight to the media ports of that host**, so:

- If its ports are only open inside its network, **only whoever is in that network, or in its VPN, enters**, whatever federation says.
  A tunnel like Cloudflare's carries the page and not the call. Nothing here changes that; [CALLS.md](CALLS.md#reaching-the-server)
  says what is needed.
- Before entering, a test of the connection says "Tu red no llega al vídeo de Sede B" instead of an empty call.

Joining the LiveKit of two instances was left out: what can be run by oneself does not do it, and both would need to reach each other.

### 7.2 Coming in

- **Ringing at home**, through section 4. **Entrar** makes the visit and ends in the call, in a tab of the host. **Rechazar** is sent to
  the host by the same door, and it is the only thing that can be done through it besides reading.
- **By its link**, with **Entrar con otra instancia** on the page of the host. If they are not invited they wait at the door, as today.
- Whoever has never come does not get a letter for a call: it would arrive late. The link is given to them by other means; and
  if B approves each new person, that comes before, so the screen advises to do it on another day.

### 7.3 What a guest does

They cannot record (`calls.record` is out of their limit) nor, with K6, start one outside a conversation where they are. If it is being
recorded **they are told before entering**, and not only inside: the recording stays in another institution. Losing the visit takes
them out of the call, as it does today with any session: a call longer than the 8 hours asks them to come in again.

## 8. What is kept

| Where    | What                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| The Hub  | The sealed letter of an invitation until it is delivered: it sees the two instances and the hour                                      |
| The home | Whom its people listen to, the invitations that they got, and once a day that a person listened to that host. Not what they were told |
| The host | What it keeps today of its chat, calendars and calls; the invitations that it sent; and once a day for each person that they listened |

A migration (**New**), additive: `federation_invitation` at the host, `federation_remote_invitation` and `federation_listen` at
home, and two more kinds of letter. (Built with the letters and the list of what was offered, that already had what was needed:
`federation_invitation`, `federation_listen`, and no more.) The card says with one more field that an instance knows this, as with the search: with one of
before nothing of this is offered, and the rest goes on.

## 9. Limits

| What                                   | Limit                                        |
| -------------------------------------- | -------------------------------------------- |
| Hosts that a person listens to         | 5                                            |
| Questions held at once                 | 3 for each person, 200 for each instance     |
| Questions of a person                  | 60 a minute                                  |
| An answer                              | 64 KB; 50 conversations, 500 events          |
| Invitations waiting                    | 50 for each sender, together with the offers |
| Guests of an instance in calls at once | Half of what the host admits in all          |

## 10. Threats

| Threat                                                 | What stops it                                                                             | What remains                                                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **The host reads an encrypted conversation**           | It only has closed keys                                                                   | It gives out the keys and the page: a dishonest one could get in between ([5.2](#52-encryption)) |
| Knowing when somebody is at their computer             | Off at first, chosen for each host                                                        | The host that they chose knows it. Its people do not: listening does not show them as connected  |
| A stolen pass                                          | 5 minutes, one host, names and numbers but no text                                        | Those minutes                                                                                    |
| Finding out who works at an institution                | An invitation never says whether the user exists                                          | That they came, once they do                                                                     |
| Unwanted invitations                                   | `federation.share`, that no role has at first; limits; **Dejar de recibir** covers them   | Whoever has the permission may insist within the limit                                           |
| Names made to deceive, in a conversation or a call     | The instance beside the name, put by whoever shows it and not by who sends it; plain text | Two similar names of one instance                                                                |
| **Somebody is recorded in another institution**        | Told before entering and inside                                                           | The recording is not theirs, and cannot be asked back through Grafito                            |
| An institution cannot answer for what its people wrote | The screen says where it stays                                                            | It has to be settled between the institutions, as in D8                                          |
| Using up the calls or the connections of the host      | Limits by person and instance; the door does not open a session                           | Those limits, by people who were admitted                                                        |
| Growing what a guest may do                            | The list of Phase 7 does not grow; the door reads, and declines a call                    | —                                                                                                |
| Somebody leaves the home                               | Their passes stop at once, and the visit as in Phase 7                                    | 8 hours at most, without the Hub                                                                 |
| The home is taken                                      | The host closes all its people at once                                                    | It can enter as any of its people, also here. Old encrypted messages need the code of each one   |

## 11. Tests

On the bench of A, B and C in Chrome, and on PGLite for each refusal. Each part is accepted by itself.

**Hearing at home**

1. With the host closed, a message is shown at home in less than 3 seconds, with who and how many, and **its text is in no answer**.
2. Off at first: without choosing it, no browser asks the host for anything.
3. Each check of the pass has its false one, and the pass of the search is refused here, and the other way round.
4. Taken out of a group, or without the permission, it stops being in the next answer. With the visits ended, it is refused.
5. The Hub and A have no mark of the names, nor of the text. With the Hub stopped it goes on.
6. With 200 questions held, the host answers its own people as before.

**Chat**

7. Somebody who never came is invited, comes, and both write encrypted; the database of B has no mark of what was said.
8. To a user that does not exist, everything looks the same to whoever invites.
9. Without `federation.share` nobody invites. Taken back, the invitation opens nothing.

**Calendar**

10. An event changed at the host is seen changed at home. When it is no longer shared it goes, and **home keeps nothing**.
11. Without `federation.share` a calendar is not shared with somebody of another instance; one shared before stays.
12. One that repeats, one of all day, and two time zones are seen on the same day at both sides.

**Calls**

13. It rings at home, and **Entrar** ends in the call with sound and picture. **Rechazar** stops it.
14. By link, somebody not invited waits at the door. With the ports closed, the screen says why.
15. Told that it is being recorded before entering. Closed by the host in the middle, they are out in half a minute.

And without federation, or with an instance of before, nothing changes.

## 12. In which order

| Part | What                                                   | Size | Needs                                   |
| ---- | ------------------------------------------------------ | ---- | --------------------------------------- |
| 11.1 | Hearing at home, with the messages of who already came | M    | —                                       |
| 11.2 | Chat: inviting, and what a guest may start             | S–M  | 11.1                                    |
| 11.3 | Calendar at home, and its permission                   | M    | 11.1                                    |
| 11.4 | Calls: ringing, the link, and the notice of recording  | S–M  | 11.1, and media ports that others reach |

11.1 is the delicate one: a connection held for each person and host. After it something useful is in place already. The number
of the conversation (K5) goes apart, before or after.

## 13. Decisions for the owner

| #   | Question                                                                  | Recommendation                                                                                                          |
| --- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| K1  | Does each conversation live at one host, without Matrix?                  | Yes. It adds no service nor server-to-server connections. It leaves out talking with other software                     |
| K2  | Does the browser listen to the hosts, only while Grafito is open?         | Yes. The alternative is minutes of delay through the Hub, that then knows when each one is written to                   |
| K3  | Is listening off until each person chooses it?                            | Yes. The price: whoever does not turn it on hears nothing                                                               |
| K4  | Does inviting to talk, or sharing a calendar, ask for `federation.share`? | Yes. It narrows what may be done today with calendars. Talking with whoever already came asks only for **Chat**         |
| K5  | Add a number to compare the keys of a conversation?                       | Yes, in a commit of its own, for everybody                                                                              |
| K6  | May a guest make groups, or start calls outside a conversation?           | No. It takes away something that they can do today where the administrator gave them those permissions                  |
| K7  | Leave the invitations to an event, with their answers, for later?         | Yes. Attendees have to exist inside an instance first                                                                   |
| K8  | Build the four parts, or only some?                                       | 11.1 and 11.2 first. 11.4 only if the media ports of the host will be reachable by the others, by the Internet or a VPN |

## 14. What was built

| Part (11.1 and 11.2)      | Where                                                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Shapes and limits         | `src/domain/federation/news.ts`                                                                                            |
| The door                  | `src/server/federation/news-door.ts` and `src/routes/api/federation/news.ts`, over `guest-door.ts`, that the search shares |
| What wakes a question     | `follow` in `src/server/live-hub.ts`                                                                                       |
| Whom one listens to       | `src/server/federation/listening.ts`, `src/components/account/Travels.tsx`                                                 |
| Who asks, in the browser  | `src/app/news-elsewhere.ts` and `src/app/elsewhere.ts`; it is shown by `src/components/notices/Bell.tsx`                   |
| The invitations           | `src/server/federation/invitations.ts`, `src/components/share/InviteOutside.tsx`                                           |
| Ending in a conversation  | `openGoing` in `src/server/federation/visits.ts`, `/federation/open`                                                       |
| What a guest may not (K6) | `createGroup` in `src/server/chat.ts`, `createCall` in `src/server/calls.ts`                                               |
| The tables                | `migrations/0100_federation_talk.sql`                                                                                      |

| Part (11.3)              | Where                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Shapes and limits        | `src/domain/federation/calendars.ts`                                                                               |
| The door                 | `src/server/federation/calendar-door.ts` and `src/routes/api/federation/calendar.ts`, over `guest-door.ts`         |
| Whose calendars one sees | `src/server/federation/listening.ts`, chosen in **Calendario** itself                                              |
| Who asks, and the screen | `src/app/calendar/elsewhere.ts`, `src/components/calendar/OutsideCalendars.tsx`                                    |
| Sharing one              | `src/server/federation/invitations.ts`, and the permission in `calendarShare` (`src/server/calendar.functions.ts`) |
| The tables               | `migrations/0101_federation_calendar.sql`                                                                          |

| Part (11.4)                | Where                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Ringing, and declining     | `rings` and `decline` in `src/domain/federation/news.ts` and `news-door.ts`; `ringingFor` in `src/server/calls.ts` |
| At home                    | `src/app/news-elsewhere.ts`, `src/components/calls/IncomingCalls.tsx`                                              |
| Ending in the call         | `openGoing` in `src/server/federation/visits.ts`; the link, in `src/components/access/AccessGate.tsx`              |
| Told that it is recorded   | `callBefore` and `callEnter` in `src/server/calls.functions.ts`, `src/components/calls/CallsScreen.tsx`            |
| The test of the connection | `callReach` in `src/server/calls.functions.ts`, `src/app/calls/reach.ts`                                           |
| Half of the places         | `roomForInstance` in `src/server/calls.ts`                                                                         |

Done otherwise, in the calls:

- **It needed no table nor mark in the card.** An instance of before hears of messages as always, and not of calls.
- Answering ends in the look before entering, and not inside: a browser gives sound to a page after a press on it, and that is where the
  recording and the network are told.
- **The server asks for the yes to being recorded**, and not only the screen. If it starts while somebody waits at the door, they are
  asked before they enter. Whoever is inside when it starts is told then, as anybody.
- The test enters an empty room for a moment. In Firefox it is not made: without the microphone on, that browser hides its
  addresses and the answer would be a false no.
- Somebody of another instance whose visit is closed is out of the call at once.

Done otherwise, in the rest:

- **Seeing the calendars of an instance is chosen, off at first**, as hearing is and apart from it: that instance then knows when
  they are looked at.
- The door of the news says nothing of calendars. The window asks the days on screen when it opens, when it comes back to the
  front and every two minutes, as it does with one's own. It has a door and a pass of its own: 60 questions a minute for each
  person, 20 at once for each instance. A year is asked in six parts.
- Home does keep which of those calendars somebody hid and the color they gave them, by their id, without a name.
- Somebody of outside who is given a calendar hears of it at home, whichever way it was given; and it goes from there when it is taken
  away, or their role loses **Calendario**.
- An invitation travels as an offer does, with the same letters and in the same list at home, marked as one to talk.
- It opens from its notice too, straight to the conversation.
- The last page that closes loses nothing: what is unread comes again from the host when Grafito is opened.
- The 3 and the 200 questions held are counted in each copy of the app; those of a minute, in Redis when there is one.

Tests: `tests/server/federation/talk.test.ts` and `calendar.test.ts`, and `tests/server/calls.test.ts`, on PGLite; and
`tests/federation/talk.e2e.mjs`, `calendars.e2e.mjs` and `calls.e2e.mjs` on the bench.

Measured there, in Chrome: a message was told at home in 0.05 to 0.1 s when a question was waiting, and in 1.9 s when it fell in the
pause of 2 s between two. With 199 questions held, the sign-in page of B took 6 ms as before.

**Not tried yet:** Firefox and Safari; a real recording with somebody of another instance in it, whose notice was tried with one written in
the database; and a home on the internet with a host in a local network, on two machines.
