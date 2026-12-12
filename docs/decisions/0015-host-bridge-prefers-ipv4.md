# 0015 — host_bridge prefers IPv4 when resolving names
- **Date:** 2026-12-12
- **Status:** `ACCEPTED`

## Context
The review album of 6 PNG 2048×2048 (about 33 MB) timed out at 60 s and then 240 s. Measured the same minute on this machine: 3 MB to `api.telegram.org` took 31.4 s by default in Node and 2.3 s with IPv4 first (curl: 68 KB/s over IPv6, 810 KB/s over IPv4). DNS returns the IPv6 address first and the connection succeeds, so the slow route is chosen. The machine runs Cloudflare WARP and Tailscale; which one slows IPv6 was not isolated.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. `setDefaultResultOrder("ipv4first")` at start of `main()` | One line, fixes every outbound call (Telegram, Gemini), no config | Affects the whole process; no test |
| B. Setting in `settings`/`.env` | Switchable | More code and a new knob for a fault of one machine (YAGNI) |
| C. Shrink the album (1024 px previews) | Less data | Reviewer no longer sees the real image; needs an image resize |
| D. Only raise the timeouts | No logic change | Does not help: 33 MB at 68 KB/s needs about 9 min |

## Decision
A. It removes the cause with the least code. Timeouts were also raised (host_bridge 240 s, n8n 270 s) as headroom.

## Consequences
Album of 33 MB now takes about 40 s. To undo: delete the `setDefaultResultOrder` line in `host_bridge/src/server.ts` and restart the Scheduled Task. If sends turn slow again, compare `curl -4` and `curl -6` on the same file, and try turning WARP or Tailscale off. Revisit if the network moves to a host with working IPv6.
