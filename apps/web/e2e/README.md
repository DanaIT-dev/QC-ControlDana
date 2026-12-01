# Playwright / E2E

Playwright-сюиты лежат в `apps/web/e2e`. Они не используют development-базу.

```bash
pnpm exec playwright install chromium
pnpm test:e2e
```

`pnpm test:e2e` — обёртка `packages/database/scripts/run-e2e.ts`. Она:

1. До первой записи проверяет loopback-сервер, фактическое имя базы `postgres`, SMTP, S3 и адреса приложения. Исторический Excel для этого запуска не нужен.
2. Снимает checksum development (`sgr_registry`, Redis prefix `sgr` / DB 0, MinIO `sgr-attachments`).
3. Fail-closed проверяет цель (`assertE2eDatabaseTarget`) и после создания базы ещё раз читает `current_database()`: только `sgr_registry_e2e`, Redis DB 14 / `sgr-e2e`, bucket `sgr-attachments-e2e`, loopback, runtime-роли не migrator/owner.
4. Пересоздаёт только `sgr_registry_e2e`, мигрирует, seed, создаёт fixture SUPER_ADMIN и отказывается стартовать, если в базе есть адрес вне `example.sgr.local`.
5. Запускает проект `chromium`, включая синтетический импорт. Проект `historical` в этот запуск не входит.
6. Поднимает web/api/worker на портах 3200/3201/3202 (`reuseExistingServer: false`, не `pnpm dev`). Next.js пишет в `.next-e2e`, чтобы не конфликтовать с development `.next`.
7. После прогона сравнивает checksum development и удаляет только E2E DB / ключи `sgr-e2e:*` / объекты E2E-bucket.

Исторический исходник:

```bash
pnpm test:e2e:historical
```

Команда проверяет SHA-256 `4e85fa1607c275caa1211c7b6062c75e78eaaafd7858f1586ee6842b9f935b47` до миграций. Другой файл и отсутствие файла — ошибка, не пропуск. Путь: `LEGACY_ACTS_XLSX` или `testdata/legacy-acts-registry.xlsx` / `fixtures/legacy-acts-registry.xlsx`.

Не запускайте `playwright test` напрямую: конфигурация откажется стартовать без `SGR_E2E_TARGET_CONFIRM=sgr_registry_e2e`. Прямой запуск без `--project=chromium` дополнительно включит исторический проект.

Mailpit (SMTP 1025) — локальная заглушка, общая с development UI; письма E2E не пишутся в `sgr_registry`.

Очистка test-данных: только E2E-среда. `sgr_registry` и `sgr_registry_test` скрипт не truncate и не drop.
