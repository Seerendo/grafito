# Video calls

What the video calls need from the server, how much they take and what to look at when one does not
connect. How they are used is in the [README](../README.md#video-calls).

Two services do the work, apart from the app:

- **`livekit`** ([LiveKit](https://livekit.io), Apache-2.0) receives the picture and the sound of each
  person and hands them to the others. It does not decode them.
- **`call-recorder`** (`docker/call-recorder`, part of Grafito) enters a call that is being recorded
  and writes the file.

The app only says who may enter. Each container has limits of processor and memory, so the calls
cannot take what the rest of Grafito needs.

## Reaching the server

A page opens through port `8080`, or your proxy or tunnel. The picture and the sound do not: they
go straight from each browser to two ports of the server.

| Port   | Protocol | For                                                                 |
| ------ | -------- | ------------------------------------------------------------------- |
| `7882` | UDP      | Pictures and sound                                                  |
| `7881` | TCP      | The same, for networks that do not let UDP out. It works less well. |

A tunnel such as Cloudflare's carries neither of them. Browsers also only give the camera and the
microphone to pages with **HTTPS**, or on `localhost`.

Without configuration, the calls only work on the computer Grafito runs on. To use them from others:

### On a Linux server

LiveKit uses the server's own network and finds out its addresses, also the public one, by itself.
In `.env`:

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.calls-host.yml
```

If `COMPOSE_FILE` names other files already, add this one at the end. Then:

1. `docker compose up -d`.
2. Let the two ports in through the server's firewall. With firewalld:

   ```bash
   sudo firewall-cmd --add-port=7882/udp --add-port=7881/tcp
   sudo firewall-cmd --permanent --add-port=7882/udp --add-port=7881/tcp
   ```

3. If people connect from outside your network, forward both ports to the server in the router,
   with the same numbers.

To find the public address LiveKit asks a public STUN server (Google's, by default) when it starts.
It offers that address whether or not the ports are open yet.
When the address of your connection changes, start it again: `docker compose restart livekit`.

If the gateway does not listen on `127.0.0.1:8080`, say where LiveKit finds Grafito:
`CALLS_HOOK_URL=http://127.0.0.1:9090/api/calls/hook`.

### With Docker Desktop, or with a single address

LiveKit stays in its container and is told the address browsers reach it at:

```bash
CALLS_NODE_IP=192.168.1.20
```

It takes one IPv4 address: the one of the local network, or the public one with the ports
forwarded. People on the other side of it do not connect, so on a server used from both use the
way above.

### Checking it from outside

- Look up the address your router says it has on the Internet and compare it with the one a page
  such as «what is my IP» shows. If they differ, your provider shares one address between several
  customers (CGNAT) and no port can be opened: ask it for a public address, or use a VPN such as
  Tailscale, whose address LiveKit also offers.
- Enter a call from a phone with the Wi-Fi off.

### People of other instances

Whoever comes from another instance of the [federation](FEDERATION.md#calls-with-another-instance) connects to these same two
ports, from their own network. Open them for those networks, or give those people your VPN.

## How many fit

Administración → Seguridad → **Videollamadas** sets the limits. When something does not fit, whoever
tries is told.

| Limit                  | Default    |
| ---------------------- | ---------- |
| Calls at once          | 20         |
| People in each one     | 100        |
| People in all of them  | 150        |
| Recordings at once     | 2 (4 most) |
| Upload for video calls | 100 Mbit/s |

**What limits a server at home is its upload.** Everybody sends once, and the server sends to each
one what they see. The more people, the smaller each picture and the fewer at once
(`planFor` in `src/domain/calls.ts`):

| People | Pictures at once | At most, each | At most, all of them |
| ------ | ---------------- | ------------- | -------------------- |
| 2      | 2                | 1.8 Mbit/s    | 3.6 Mbit/s           |
| 4      | 4                | 2.3 Mbit/s    | 9 Mbit/s             |
| 12     | 9                | 1.9 Mbit/s    | 23 Mbit/s            |
| 50     | 6                | 1.5 Mbit/s    | 75 Mbit/s            |
| 100    | 4                | 0.95 Mbit/s   | 95 Mbit/s            |

Set the upload a little below what your connection gives. People on the server's own network do not
use it, but they count the same. A shared screen adds up to 1.5 Mbit/s for each person, less in
larger calls.

Measured with `tests/e2e/calls-load.mjs` on a desktop computer: six calls at once with 48 people, 30
of them in one, and two recordings took 1.7 cores and 220 MB in LiveKit and 0.2 cores and 60 MB in the
recorder. Meanwhile the rest of Grafito answered in 10–20 ms (half of the requests; 95% in under
36 ms), against 6–14 ms without calls, and nothing failed.

| Variable                | What it is                                            | Default                     |
| ----------------------- | ----------------------------------------------------- | --------------------------- |
| `CALLS_CPUS`            | Cores LiveKit may use                                 | `2`                         |
| `CALLS_MEMORY`          | Memory LiveKit may use                                | `1g`                        |
| `CALLS_RECORDER_CPUS`   | Cores the recorder may use                            | `1`                         |
| `CALLS_RECORDER_MEMORY` | Memory the recorder may use                           | `512m`                      |
| `CALLS_UDP_PORT`        | UDP port for pictures and sound                       | `7882`                      |
| `CALLS_TCP_PORT`        | TCP port for pictures and sound                       | `7881`                      |
| `CALLS_URL`             | LiveKit's address as the app sees it; empty: no calls | `http://livekit:7880`       |
| `CALLS_RECORDER_URL`    | The recorder's; empty: no recordings                  | `http://call-recorder:7890` |

With calls of many people on Linux, give UDP larger buffers, or LiveKit drops packets in a burst:

```bash
echo 'net.core.rmem_max=5000000
net.core.wmem_max=5000000' | sudo tee /etc/sysctl.d/60-grafito-calls.conf
sudo sysctl --system
```

To do without them, set `CALLS_URL=` in `.env` and
`docker compose up -d --scale livekit=0 --scale call-recorder=0`.

## Recordings

- The file is a WebM with the sound of everybody and one picture: the shared screen, or whoever
  speaks. The picture is copied as it arrives, so it changes size with the connection of whoever is
  seen, and an hour takes up to about 900 MB.
- It is stored in parts of 8 MB while it is made. The space of its place (the vault of whoever
  records, or the workspace) is checked before starting and every 10 seconds. When there is none
  left it stops, and what was recorded is kept.
- It goes on when whoever started it loses the connection. It ends with the call, or a minute after
  the last person leaves.
- If the recorder or the server stops halfway, what had arrived is saved when it is noticed, within
  a couple of minutes.
- The antivirus does not scan it and the upload limit does not apply: Grafito makes the file itself.
  If [files are encrypted](OPERATIONS.md#encrypted-files), it is too.
- It needs MinIO or S3.

## Security

- To enter, the browser gets a pass for one person and one call, good for two minutes. The role, the
  extension and whether they may enter are checked for each pass. Losing the session or the
  permission takes them out of the call.
- The key that signs the passes and the recorder's token are created by Grafito in the volume
  `grafito_calls`, which only the app, LiveKit and the recorder have. If it is lost they are made
  again.
- The gateway only passes on `/rtc`, where the browser connects. LiveKit's administration is not
  reachable from outside.
- Pictures and sound travel encrypted to the server (DTLS-SRTP), not end to end: LiveKit has to
  read them to hand them out and the recorder to record them.
- The chat of a call is not end-to-end encrypted, unlike Grafito's chat: whoever comes in later sees
  what was written. It is deleted when the call ends.

## When something is down

| Symptom                                        | Look at                                                                                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| There are no video calls anywhere              | Administración → Extensiones → **Videollamadas**, and `docker compose logs livekit`. The role needs the permission **Videollamadas**. |
| «No se pudo conectar con el servidor de vídeo» | The two ports, in the server's firewall and in the router; the address LiveKit offers (above).                                        |
| It works inside the network and not outside    | The router, or CGNAT. Restart `livekit` if the public address changed.                                                                |
| The browser never asks for the camera          | The page needs HTTPS.                                                                                                                 |
| «El servicio de grabación no responde»         | `docker compose logs call-recorder`                                                                                                   |
| Pictures freeze for everybody in large calls   | The upload limit is above what the connection gives; the UDP buffers; `docker stats`.                                                 |
