# CHANGELOG — контракт API для агента

Версия здесь совпадает с `info.version` в `api/openapi.json`.

## 1.0.0 — 2026-11-29

Первый публичный контракт.

- Журнал: `mining`, `transfer`, `fiat`, `swap`, CRUD + фильтры.
- Справочники: assets, pools, services, wallets; `banks` только чтение.
- Счётчики: `meters` (архив/восстановление), `power`.
- Помощники: `balances`, `periods`, `cbr-rate`, `me`, `openapi.json`.
- Аутентификация: Bearer-ключ `cb_live_…`, скоупы `read`/`write`, sha256 в базе.
- Идемпотентность: `Idempotency-Key` на запись, claim-before-execute.
- Бизнес-правила возвращаются `422` с человеческим текстом.
- Лимиты: 120 запросов/мин на ключ, тело до 64 КБ.

## 1.2.0 — 2026-12-02

Вложения: доказательство связи с реальным миром — только у показаний счётчика
и вывода в фиат (продажа за рубли).

- `GET/POST /journal/{id}/attachments` — список и загрузка; POST только для записей `type=fiat`.
- `GET/POST /meters/{id}/attachments?year&month` — вложения показания (фото табло).
- `GET /attachments/{id}/file` — бинарное скачивание (content-type = mime).
- `DELETE /attachments/{id}` — удаление; закрытый период не даёт.
- Загрузка: JSON `{name, mime, dataUrl}` (data URL base64), тело до 14 МБ; файл до 10 МБ, до 5 на запись.
- Типы: PDF, PNG, JPEG, WEBP, GIF, MP4, WEBM; сервер проверяет magic bytes содержимого.
- Схемы: AttachmentMeta, AttachmentList, AttachmentUpload.

## 1.1.0 — 2026-12-02

- Удалён `GET /skill.md`: skill переехал в этот репозиторий (единственный источник).
- Кабинет и `/api/docs` ссылаются на репозиторий; скачивание файла из настроек убрано.
- Остальные эндпоинты и правила без изменений.
