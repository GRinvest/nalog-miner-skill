# CHANGELOG — accounting API contract for the agent

The version here matches `info.version` in `api/openapi.json`.

## 1.0.0 — 2026-11-29

First public contract.

- Journal: `mining`, `transfer`, `fiat`, `swap`, CRUD and filters.
- Catalogs: assets, pools, services, wallets; `banks` is read-only.
- Meters: `meters` (archive/restore), `power`.
- Helpers: `balances`, `periods`, `cbr-rate`, `me`, `openapi.json`.
- Auth: Bearer key `cb_live_…`, scopes `read`/`write`, sha256 stored.
- Idempotency: `Idempotency-Key` on writes, claim-before-execute.
- Business rules return `422` with a human-readable message.
- Limits: 120 requests/min per key, body up to 64 KB.

## 1.2.0 — 2026-12-02

Attachments: real-world evidence, only on meter readings and fiat withdrawals (ruble sales).

- `GET/POST /journal/{id}/attachments` — list and upload; POST only for `type=fiat` rows.
- `GET/POST /meters/{id}/attachments?year&month` — meter-reading attachments (display photo).
- `GET /attachments/{id}/file` — binary download (content-type = mime).
- `DELETE /attachments/{id}` — delete; a closed period refuses it.
- Upload: JSON `{name, mime, dataUrl}` (base64 data URL), body up to 14 MB; file up to 10 MB, up to 5 per record.
- Types: PDF, PNG, JPEG, WEBP, GIF, MP4, WEBM; the server checks magic bytes.
- Schemas: AttachmentMeta, AttachmentList, AttachmentUpload.

## 1.1.0 — 2026-12-02

- Removed `GET /skill.md`: the skill moved into this repository (the only source).
- The cabinet and `/api/docs` link to the repository; the settings download was removed.
- Other endpoints and rules are unchanged.
