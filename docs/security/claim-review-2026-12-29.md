# Statement review, 2026-12-29

Public statements compared with the code of 3.2.169 (`ba1ecc4`) and the branch based on 3.2.170 (`400472d`), not yet
released at the time. The evidence was moved to 3.2.171 on 2026-12-30; the reviewed enforcement code had not changed. The current statements are in [claims.md](claims.md).

| Where | Before | After | Why |
|---|---|---|---|
| Engineering standards 2.2 | Replication, Proxmox and SMTP secrets are encrypted at rest | Only replication SSH and Proxmox credentials are; the exceptions are named | Alert channel settings, two-factor secrets and Pushover keys are stored readable |
| SECURITY.md, installation guide | The key is derived from `APP_SECRET_KEY` | `APP_SECRET_KEY` is the key | `services/secrets.ts` uses it directly |
| SECURITY.md | Outbound TLS is always verified | HTTPS certificates are verified; two alert channels can be unencrypted | Webhooks accept `http://`; mail encryption depends on the server unless required |
| SECURITY.md | Standard users are read-only by default | Read-only accounts can download files, images and installers; only administrators restore | The two rights are separate in the code |
| README | A software bill of materials is produced | CI makes one per commit; releases up to 3.2.171 have none | It was a CI file that expires |
| README | Two security sections, one after the closing line | One summary below the introduction, one section on practices | Repetition |
| About, Documentation | Install from this server's `/downloads/install.sh` | Install from GitHub | St0r does not put that file there |
| Documentation | St0r updates itself | An open page checks for updates; an administrator starts them | `UpdateNotification.tsx`, `routes/version.ts` |
| Engineering standards 2.3 | Did not list the source evidence, Scorecard and Python CodeQL jobs | Listed, with "not required to merge" | They run, but do not block a merge |
| `docs/github-about.md` | There are no workflows | Corrected | Out of date |

Kept as they were: the response time in SECURITY.md, which is the maintainer's own commitment, and the statements on
signed updates, HTTPS, sessions, the service account and the audit log, which matched the code.

Links to earlier headings still work, including `#security-assurance` in the README.
