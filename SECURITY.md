# Security Policy & Trust Model (`remona-desktop`)

`remona-desktop` is an open-source Electron desktop client. Every line of client code is assumed to be publicly readable by attackers. All security controls follow defense-in-depth and never rely on client secrecy.

## 1. Architecture & Trust Boundaries

`remona-desktop` interacts with three distinct network domains, each with its own trust boundary:

1. **Local Host (Trusted UI + Sandboxed Renderer)**
   - Electron renders the UI inside a sandboxed renderer with `contextIsolation: true`, `nodeIntegration: false`, and strict CSP (`object-src 'none'; base-uri 'none'; form-action 'none'`).
   - All privileged capabilities (filesystem, terminal, git, provider credentials, updater, remote server) live exclusively in the Electron main process behind `shared/remona-api.js`.
   - Local loopback HTTP services (`providers/gateway.js`, `browser/control.js`, `providers/oauth.js`) bind to `127.0.0.1`, enforce loopback `Host` header checks against DNS rebinding, and verify per-session random bearer tokens with constant-time `crypto.timingSafeEqual`.

2. **Hosted Platform (`remona.net`)**
   - Commercial authentication, billing, quota enforcement, and inference routing are enforced strictly server-side on `remona.net`.
   - `remona-desktop` authenticates to `remona.net` via OAuth 2.0 Authorization Code + PKCE (`S256`) or user-supplied API keys over HTTPS.

3. **Custom & Local BYOK Endpoints (`custom`, `custom-messages`, `local`)**
   - Users can configure their own OpenAI-compatible or Messages-compatible endpoints, including local loopback (`127.0.0.1`, `localhost`, `::1`) and LAN (`RFC1918`) model servers.
   - Outbound provider requests in `providers/gateway.js` allow loopback/LAN BYOK servers while unconditionally blocking cloud metadata and link-local addresses (`169.254.0.0/16`, IPv4-mapped IPv6 `::ffff:169.254.0.0/112`, `fe80::/10`, `fd00:ec2::254`, `0.0.0.0/8`, `::`, `metadata.google.internal`, `metadata.goog`), rejecting embedded URL credentials (`user:pass@host`), disabling automatic credential-bearing redirects (`redirect: 'manual'`), and enforcing `https://` for non-loopback OAuth providers.

## 2. Credential Storage & OAuth 2.0 + PKCE

- **OS Keychain Encryption (`providers/secrets.js`, `providers/store.js`)**: API keys, OAuth access/refresh tokens, search keys, and image generation keys are encrypted at rest via Electron `safeStorage` (`enc:v1:` envelopes — Windows DPAPI, macOS Keychain, Linux `libsecret`/`kwallet`).
- **Weak/Unavailable Vault Detection**: `secrets.js` exposes `diagnosticForVault()` to flag missing OS keyrings or Linux `basic_text` fallback explicitly rather than failing silently. Encrypted records remain locked (`keyLocked: true`) rather than being overwritten or cleared if the OS vault is temporarily unavailable.
- **OAuth Loopback Callback Hardening (`providers/oauth.js`)**:
  - Enforces `https://` on all non-loopback OAuth base URLs and forbids embedded URL userinfo.
  - Disables automatic HTTP redirects (`redirect: 'manual'`) on token exchange, refresh, revoke, and userinfo requests.
  - Validates loopback `Host`, exact `/oauth/callback` path, and constant-time `state` **before** processing or rendering `error`/`error_description`.
  - HTML-escapes all callback page output and responds with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store`.

## 3. Auto-Updater Integrity (`updater.js`)

- **Offline Ed25519 Release Signing**: Packaged updates verify a detached Ed25519 signature (`signatureAlg: "ed25519"`) over the canonical release payload:
  ```text
  remona-desktop-release-v1
  version=<version>
  sha256=<lowercase-hex>
  size=<bytes>
  url=<https-download-url>
  minVersion=<minVersion-or-empty>
  ```
  using the pinned public key embedded in `updater.js` (`DEFAULT_RELEASE_PUBLIC_KEY`). Unsigned, malformed, or tampered manifests are rejected before download.
- **Packaged Override Lock**: When `packaged === true`, `process.env.REMONA_UPDATE_URL` is ignored and local `http://` manifest/download URLs are rejected.
- **Safe Manual Redirects**: Both manifest checks and binary downloads use `redirect: 'manual'`, following at most 3 hops and verifying every `Location` target stays on `https:` within `ALLOWED_DOWNLOAD_HOSTS` (`remona.net`, `www.remona.net`).
- **Pre-Install Verification**: Downloaded installers are verified for exact byte length and SHA-256 digest upon completion and re-verified immediately before executing the installer. `updater.js` also provides an optional `verifyAuthenticode` hook for Windows Authenticode publisher validation once an EV code-signing certificate is provisioned in CI.

## 4. LAN Remote Control & Relay Isolation (`providers/remote.js`, `providers/relay.js`)

- **LAN Peer Gate**: The local remote server rejects non-LAN peers (`peerAllowed(ip, localAddresses())`) **before** evaluating authentication tokens.
- **Split Relay Credentials**: Relay configuration derives/maintains two distinct values:
  - `channelId`: public channel path segment placed in the phone URL (`https://<relay>/<channelId>/#t=<remoteToken>`).
  - `hostSecret`: desktop-only secret sent exclusively in the `X-Relay-Host-Secret` HTTP header on `/_relay/{hello,poll,reply,bye}` and never exposed in QR codes, phone URLs, or renderer status snapshots.
  - Non-loopback relay endpoints must use `https://`.
- **Fragment + `HttpOnly` Cookie Authentication**:
  - Remote pairing URLs carry the session token in the URL fragment (`#t=`), never in query strings (`?t=`).
  - Client scripts immediately scrub `#t=` via `history.replaceState` and exchange it via `POST /__auth` (`X-Remote-Token` header) for an `HttpOnly; SameSite=Strict` session cookie (`Secure` when accessed via relay).
  - Query-string authentication (`?t=`) and path-embedded gateway tokens (`/__gw/<token>/`) are rejected (`403`).
- **Relay & `localOnly` IPC Boundaries**:
  - Requests arriving over the public relay (`relay:` prefix) are blocked (`403`) on `/__ipc`, `/__bridge.js`, `/__remote.css`, `/__events`, `/__gw`, and desktop UI assets; only the compact mobile endpoints (`/`, `/__auth`, `/manifest.webmanifest`, `/icon.svg`, `/api/*`) are reachable.
  - On LAN desktop bridge calls (`POST /__ipc`), `remote.js` enforces an explicit server-side allowlist derived from `shared/remona-api.js` and rejects all `localOnly: true` host-control and secret-management channels (including `term:*`, `mcp:save`/`remove`/`connect`/`disconnect`, `market:*`, `plugins:*`, `providers:*` mutations/exports/OAuth, `updater:*`, `shell:openExternal`/`openPath`, `file:read`, `dialog:pickFolder`, `clipboard:readText`, `memory:write`, `procwatch:start`/`stop`/`remove`, `background:kill`, `remote:*`, `relay:*`, and `video:*` mutations).

## 5. Reporting a Vulnerability

Please do not open public GitHub issues for suspected security vulnerabilities. Report vulnerabilities privately to the reMona security team (`security@remona.net`) with reproduction steps, affected component/version, and impact assessment.
