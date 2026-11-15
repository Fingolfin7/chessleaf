# Hosting Chessleaf

The Vite frontend and Python API share one HTTPS origin. Anyone can register an account. Each account has its own private books, saved work, and model connections.

The current app is [chessleaf.onrender.com](https://chessleaf.onrender.com), deployed from `fable/next-work` on Render's free Frankfurt service. Neon stores records in Frankfurt; the private S3 bucket is in Stockholm. Infrastructure credentials stay outside this repository.

## Infrastructure

- **Render:** one Docker web service, one instance and one Uvicorn worker. The image builds the frontend and includes the recognition model. Health: `/api/health`.
- **Neon:** a separate Postgres project. `chessleaf_records` holds book metadata, analysis, passages, corrections, reading positions, diagram ID registries, and encrypted model credentials. Django/allauth stores accounts and revocable sessions in the same database. Startup applies migrations automatically.
- **S3:** a private bucket holds original uploads and artwork created by position corrections. Generated pages, OCR, and recognition caches regenerate in Render's temporary directory.

S3 storage and requests have usage charges. Render and Neon free-plan limits and cold starts apply. No keep-alive traffic is needed. Only one process/instance may own this cache: file mirrors and locks are process-local.

## Configuration

`render.yaml` describes the service. Supply credentials as Render secrets, never in Git:

| Variable | Purpose |
|---|---|
| `CHESSLEAF_HOSTED=1` | Requires hosted persistence and login; incomplete configuration prevents startup. |
| `CHESSLEAF_ACCOUNTS=1` | Enables public sign-up and private libraries per account. |
| `CHESSLEAF_PUBLIC_URL` | Canonical HTTPS origin; defaults to `https://chessleaf.onrender.com`. |
| `CHESSLEAF_DATA_DIR=/tmp/chessleaf` | Disposable working cache. |
| `DATABASE_URL` | Separate Chessleaf Neon connection string, with TLS. |
| `CHESSLEAF_ENCRYPTION_KEY` | Stable Fernet key, retained separately from the database. |
| `CHESSLEAF_PASSWORD` | Optional previous library password, retained only for one-time import. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Dedicated identity limited to the Chessleaf bucket. |
| `AWS_STORAGE_BUCKET_NAME` | Private Chessleaf bucket. |
| `AWS_S3_REGION_NAME` | Bucket region; provisioning uses `eu-north-1`. |
| `CHESSLEAF_ART_SCAN_LIMIT=24` | Bounds background sampling on the small instance. |

## AWS setup

Review and run `infra/create_storage.py` in authenticated AWS CloudShell. It creates the Chessleaf bucket and dedicated identity, blocks public access, enforces bucket ownership and TLS, enables AES-256 encryption and versioning, and bounds noncurrent history to 30 days. The identity may list and read/write that bucket; it cannot administer it or access other applications.

The script writes a private `~/chessleaf-storage.json` file and prints only status. Transfer values securely to Render. Never commit or log it or use a root access key. The script refuses to create another key if one already exists.

## Accounts and devices

Create an account at the hosted address, then install from the browser's app menu or Safari's **Add to Home Screen**. Use the same account on each device. Hosted use needs no local CA or LAN address.

Username/email and password sign-in uses Django/allauth, adapted from AutumnWeb. Passwords are salted and hashed. Hosted sessions use Secure, HttpOnly, SameSite=Lax cookies and database revocation. Auth forms require CSRF tokens; writes reject foreign origins; allauth limits repeated login attempts. Changing a password revokes other device sessions. **Settings → Manage account** manages passwords and connected sign-in methods; **Sign out of library** revokes that session.

Every private API request carries the account identity it was opened under. Stale tabs cannot save into a newly signed-in account. Artwork URLs and browser save queues are scoped to the account. Account routes live under `/api/accounts/` so existing installed service workers already exclude them from the shell cache.

### Google and GitHub

Create separate Chessleaf OAuth clients and place credentials in Render secrets:

| Provider | Secrets | Production callback |
|---|---|---|
| Google | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | `https://chessleaf.onrender.com/api/accounts/google/login/callback/` |
| GitHub | `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` | `https://chessleaf.onrender.com/api/accounts/github/login/callback/` |

Google uses `openid profile email`, online access and PKCE. GitHub uses `user:email`; no repository or organisation access is requested. Provider buttons appear only when both credentials are configured. Upstream OAuth tokens are not stored. Matching email addresses never automatically merge accounts: sign in to the existing account, then explicitly connect the provider through **Manage account**. Disconnecting the final usable sign-in method is blocked.

### Email recovery

Configure `EMAIL_HOST`, `EMAIL_PORT` (default 587), `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, and `DEFAULT_FROM_EMAIL` for TLS SMTP. Until configured, password reset by email is unavailable and its link is hidden. A connected Google/GitHub identity provides another sign-in method. Verify actual delivery before advertising email recovery.

### Importing the previous shared library

Existing records remain preserved. Its owner creates a personal account, opens **Manage account → Import a previous library**, and enters the previous library password once. Import copies originals and corrected artwork into that account's S3 prefix and saved records in one database transaction. The previous library can be claimed only once. Conflicting books or new model credentials are rejected to preserve both sets of work. Other accounts start empty. The previous password no longer signs in to the app.

## Saves and recovery

Records commit to Neon before the API acknowledges them. Startup restores records into a fresh working directory. Account records use `users/<account-id>/` prefixes in Neon and S3. Originals download only when required; artwork is served through the authenticated API. Unsaved passage drafts and generated caches do not survive service replacement.

Reading position syncs after a page finishes loading. Other devices load changes on reload or when reopening a book. Simultaneous edits use the last completed save. The account-scoped browser analysis queue handles interrupted saves; it is not a complete offline replica.

Retain Neon, S3, and the Render encryption key together for recovery. The database alone lacks original books; S3 alone lacks analysis. Local libraries are not migrated automatically.

Verify health, unauthenticated rejection, registration and login/logout, separate libraries, phone/laptop handoff, and recovery after replacing the disposable cache before declaring deployment ready.
