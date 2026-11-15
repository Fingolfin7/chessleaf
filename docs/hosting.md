# Hosting Chessleaf

The Vite frontend and Python API share one HTTPS origin. Hosted mode is a private, single-owner library, shared by devices that know its password. It is not a public multi-user service.

The current library is [chessleaf.onrender.com](https://chessleaf.onrender.com), deployed from `fable/next-work` on Render's free Frankfurt service. Neon stores its records in Frankfurt; the private S3 bucket is in Stockholm. Its library password and infrastructure credentials are kept outside this repository.

## Infrastructure

- **Render:** one Docker web service on the free plan, one instance and one Uvicorn worker. The image builds the frontend and includes the recognition model. Health: `/api/health`.
- **Neon:** a separate Postgres project. `chessleaf_records` holds book metadata, analysis, confirmed passages, corrections, reading positions, diagram ID registries, and encrypted provider settings. Startup creates the schema automatically.
- **S3:** a separate private bucket holds original uploads and artwork created by position corrections. Generated pages, OCR, and recognition caches are disposable and regenerate in Render’s temporary directory.

S3 storage and requests have usage charges. Render and Neon free-tier limits and cold starts apply. No keep-alive traffic is needed.

## Configuration

`render.yaml` describes the service. Supply credentials as Render environment secrets, never in Git:

| Variable | Purpose |
|---|---|
| `CHESSLEAF_HOSTED=1` | Requires hosted persistence and login; incomplete configuration prevents startup. |
| `CHESSLEAF_DATA_DIR=/tmp/chessleaf` | Disposable working cache, separate from any developer library. |
| `DATABASE_URL` | Separate Chessleaf Neon connection string, with TLS. |
| `CHESSLEAF_PASSWORD` | Random library password, at least 20 characters. |
| `CHESSLEAF_ENCRYPTION_KEY` | Fernet key from `Fernet.generate_key()`, retained separately from the database. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Dedicated identity limited to the Chessleaf bucket. |
| `AWS_STORAGE_BUCKET_NAME` | Private Chessleaf bucket. |
| `AWS_S3_REGION_NAME` | Bucket region; provisioning uses `eu-north-1`. |
| `CHESSLEAF_ART_SCAN_LIMIT=24` | Bounds background sampling on the small instance; local default is 80 pages. |

The Docker startup command uses Render’s `PORT`. Build from the selected deployment branch. Only one process/instance may own this cache: local file mirrors and locks are process-local.

## AWS setup

Review and run `infra/create_storage.py` in authenticated AWS CloudShell. It creates `chessleaf-library-<account-id>` and the `chessleaf-render` identity. It blocks public access, enforces bucket ownership and TLS, enables AES-256 encryption and versioning, and bounds noncurrent history to 30 days. The identity may list the new bucket and read/write its objects; it cannot administer the bucket or access other applications.

The script writes a private `~/chessleaf-storage.json` file and prints only status. Transfer its values securely to Render. Never commit or log the downloaded file or use a root access key. The script refuses to create another key if one already exists.

## Devices and authentication

Open the hosted HTTPS address, enter the library password, then install from the browser’s app menu or Safari’s **Add to Home Screen**. Hosted use needs no local CA or LAN address.

Sign-in creates a Secure, HttpOnly, SameSite=Strict cookie for 30 days. Private API routes, including page images, require it. Write requests reject foreign origins and failed password attempts are limited. Hosted login also authorizes model pairing. **Settings → Sign out of library** clears the cookie. Changing the library password invalidates existing library cookies.

Everyone with the password can access the complete library and its model settings. There are no separate users or per-book permissions.

## Saves and recovery

Records commit to Neon before the API acknowledges them. Startup restores records into a fresh working directory. Original books download from S3 only when required; corrected artwork is fetched through the authenticated API. Unsaved passage drafts and generated caches do not survive service replacement.

Reading position syncs after a page finishes loading. Other devices load saved changes on reload or when reopening a book. Simultaneous edits to the same analysis use the last completed save. The existing browser analysis queue handles interrupted saves; it is not a full offline replica or CRDT.

Retain Neon, S3, and the Render encryption key together for recovery. The database alone lacks original books; S3 alone lacks analysis. Local libraries are not migrated automatically.

Before declaring deployment ready, verify health, unauthenticated rejection, login/logout, a synthetic upload, phone/laptop reading and saved-work handoff, and recovery after replacing the disposable cache.
