-- RL-46: reviewer notes of SLOT-101 and SLOT-103. The old texts said "Блокировать" for two mistakes that no code blocks:
-- deleting archived rows (SLOT-101: at most 3 files outside the masks) and an edit of the applied 0000_init.sql (SLOT-103: drizzle/** is in
-- the ticket masks). Ana reads review_notes as rules of the system, so the notes now say there is no automatic block and the point goes into
-- the remark. Source of truth: "Контент тикетов.md" (Obsidian, approved by the owner 2026-12-03). SLOT-201 keeps "Блокировать": a .env file
-- is caught by secret_in_code.
-- Only the text of tickets.review_notes of two rows changes: the full notes as in 20261124120000_rl03_ticket_content.sql with one line replaced.
-- Idempotent: running it again sets the same text. Compatible with the old code.

update public.tickets as t
set review_notes = v.review_notes
from (values
  ('SLOT-101',
   '- Багфикс. Эталон — одна строка в `lib/services.ts`: `.where(eq(services.isActive, true))` и импорт `eq`. Страница и `GET /api/services` используют одну функцию, поэтому одна правка чинит оба.
- Смысл тикета — ориентирование: найти, откуда страница берёт данные, освоить синтаксис Drizzle, `npm test -- --ticket SLOT-101` и именование ветки.
- Хорошее решение: фильтр в запросе, общем для страницы и API; diff в 1–3 строки; остальное не тронуто.
- Типичные ошибки:
  - **Фильтр на странице** (`services.filter(...)`): UI проходит, API AC1 падает. Если ради этого добавить `isActive` в ответ, падает scaffold-тест формы ответа (лишнее поле).
  - **Фильтр по именам.** По одному архивному имени (`name !== "Keratin treatment"`) тесты не проходят: API AC1 и UI AC1 проверяют обе архивные услуги и число услуг. По обоим именам тесты проходят, но решение неверное. Спросить: «что будет, когда владелец архивирует другую услугу?»
  - `where(services.isActive)` без `eq(..., true)` работает в SQLite (0/1), но не идиоматично. Отметить, не блокировать.
  - **Удаление архивных строк** из seed или миграцией: потеря данных, на них ссылаются старые записи. Автоматической блокировки нет — сказать в замечании (Robustness, needs_attention): архивные услуги скрывают фильтром, а не удаляют.
  - Изменение сортировки или тестов.'),
  ('SLOT-103',
   '- Фича. Эталон:
  - миграция `0001_unique_active_booking` (частичный уникальный индекс);
  - `lib/bookings.ts` (`createBooking`, `assertOfferedSlot`, `assertFree`), `lib/errors.ts`;
  - `POST /api/bookings`, форма `components/booking/BookingForm.tsx`, страница `bookings/[id]`.
- Что проверять:
  - **Требование «двойную запись запрещает база».** Частичный уникальный индекс `(specialist_id, starts_at) WHERE status = ''active''` и сгенерированная миграция.
    - Индекс без `WHERE` проходит SLOT-103, но ломает SLOT-202: отменённая запись навсегда блокирует время. Стоит сказать уже сейчас.
  - **Миграцию проверять руками.** API AC5 (конкурентность) **не доказывает** наличие индекса. С better-sqlite3 синхронный обработчик атомарен в одном процессе, и check-then-insert проходит AC5 без индекса. Падает только если между проверкой и вставкой есть `await`.
  - **Транзакции better-sqlite3 синхронные.** `db.transaction(async …)` бросает «Transaction function cannot return a promise». AI-ассистенты чаще пишут async-версию.
  - **Нарушение уникальности → 409, не 500.** Ловить `SQLITE_CONSTRAINT_UNIQUE`, у Drizzle он может быть в `cause`.
  - **Пересечения с другим началом** (API AC4) индекс не покрывает. Это проверка интервалов в приложении, в той же транзакции.
  - **404 или 400.** Неизвестная или архивная услуга, неизвестный специалист → 404. Специалист без услуги, время не по сетке, вне часов или в прошлом → 400. Генератор слотов из SLOT-102 переиспользовать, не писать заново.
  - **Нормализация:** trim имени и lowercase email (API AC1).
  - **UI:**
    - на 400 форма остаётся, на 409 — alert и перезагрузка слотов, на 201 — переход;
    - у Next.js есть скрытый route announcer с `role="alert"`, поэтому на странице два alert, и тесты ищут по тексту.
- Хорошее решение: миграция сгенерирована, индекс частичный; проверка и вставка в одной транзакции; уникальность → 409; валидность слота — общий код с availability.
- Типичные ошибки:
  - Только `if` без индекса и миграции («работает у меня»).
  - **Правка `0000_init.sql`** вместо новой миграции: CI на свежей базе проходит, любая существующая база ломается. Автоматической блокировки нет — сказать в замечании (Robustness, needs_attention): применённую миграцию не правят, нужна новая.
  - `drizzle-kit push` и миграция не закоммичена: проверить `drizzle/` в diff.
  - `endsAt` берётся от клиента, а не считается от длительности услуги.
  - Ответ сырой строкой БД (`starts_at` числом, нет `serviceName`).
  - Email клиента на `/bookings/[id]`: страница открыта всем по id.
  - Нативная проверка email без `noValidate`: тесты проходят, но ошибку дизайн-системы пользователь не видит.')
) as v(code, review_notes)
where t.code = v.code;
