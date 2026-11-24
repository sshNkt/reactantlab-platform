-- RL-03: real ticket content for Slotly (sprints 1 and 2, six tickets).
-- Source of truth for every text: "Контент тикетов.md" (Obsidian, approved 2026-11-24). Texts change only by a new migration with
-- the same upsert (on conflict ... do update); never edit this one after it is applied.
-- Idempotent: on dev it updates the rows in place (ids of SLOT-101..103 are kept), on a clean database it inserts them.
-- tickets.review_notes is internal: never read it into the browser (the content tables have no RLS policies; screens read
-- explicit column lists with the secret key).

update public.projects
  set template_repo = 'slotly-template'
  where id = '00000000-0000-4000-8000-000000000001';

insert into public.sprints (id, project_id, position, goal)
values
  ('00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000001', 1, 'A client finds a free time with a specialist and books it, and a specialist is never booked twice for the same time.'),
  ('00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000001', 2, 'A client signs in, sees their bookings, and cancels or reschedules them without calling the salon.')
on conflict (id) do update set
  project_id = excluded.project_id,
  position = excluded.position,
  goal = excluded.goal;

insert into public.tickets (id, sprint_id, code, title, type, position, branch_name, test_suite, description, acceptance_criteria, ai_tip, standup_skeleton, review_notes)
values
  ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000011', 'SLOT-101',
   'Services page', 'bugfix', 1, 'slot-101-services-page', '["SLOT-101"]'::jsonb,
   'The Services page shows services the salon no longer offers, and clients try to book them. Archived services must not appear on the page or in `GET /api/services`; the remaining services stay sorted by name. Spec: [Screens › Services](docs/screens.md#services), [API › GET /api/services](docs/api.md#get-apiservices).',
   '[{"id": "SLOT-101/API/AC1", "text": "`GET /api/services` → 200 with all active services and none of the archived ones."}, {"id": "SLOT-101/API/AC2", "text": "`GET /api/services` lists services by name, A to Z."}, {"id": "SLOT-101/API/AC3", "text": "A service in `GET /api/services` has its duration in minutes and its price in cents (checked on one service from the seed)."}, {"id": "SLOT-101/UI/AC1", "text": "The Services page lists all active services and none of the archived ones."}, {"id": "SLOT-101/UI/AC2", "text": "The Services page lists services by name, A to Z."}, {"id": "SLOT-101/UI/AC3", "text": "A service on the Services page shows its duration, its price and a Book link to its booking page (checked on one service from the seed)."}]'::jsonb,
   'Before your AI assistant changes anything, ask it to trace how the Services page and `GET /api/services` get their data, file by file. Read the trace yourself and decide where the fix belongs.',
   '{"ana": "Welcome to the team. Today it''s SLOT-101: the Services page shows services the salon no longer offers. The spec is linked in the ticket.", "kai": "Run the app, open /services and compare it with the seed data. Then follow where the list comes from.", "noor": "Clients pick a service the salon dropped, and the front desk has to call them back. Let''s stop that."}'::jsonb,
   '- Багфикс. Эталон — одна строка в `lib/services.ts`: `.where(eq(services.isActive, true))` и импорт `eq`. Страница и `GET /api/services` используют одну функцию, поэтому одна правка чинит оба.
- Смысл тикета — ориентирование: найти, откуда страница берёт данные, освоить синтаксис Drizzle, `npm test -- --ticket SLOT-101` и именование ветки.
- Хорошее решение: фильтр в запросе, общем для страницы и API; diff в 1–3 строки; остальное не тронуто.
- Типичные ошибки:
  - **Фильтр на странице** (`services.filter(...)`): UI проходит, API AC1 падает. Если ради этого добавить `isActive` в ответ, падает scaffold-тест формы ответа (лишнее поле).
  - **Фильтр по именам.** По одному архивному имени (`name !== "Keratin treatment"`) тесты не проходят: API AC1 и UI AC1 проверяют обе архивные услуги и число услуг. По обоим именам тесты проходят, но решение неверное. Спросить: «что будет, когда владелец архивирует другую услугу?»
  - `where(services.isActive)` без `eq(..., true)` работает в SQLite (0/1), но не идиоматично. Отметить, не блокировать.
  - **Удаление архивных строк** из seed или миграцией: потеря данных, на них ссылаются старые записи. Блокировать.
  - Изменение сортировки или тестов.'),
  ('00000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000011', 'SLOT-102',
   'Free time', 'feature', 2, 'slot-102-free-slots', '["SLOT-102"]'::jsonb,
   'A client can open a service but can''t see when it can be booked. On the booking page, the client picks a specialist and a day and sees the free start times. Free times follow the specialist''s working hours, skip active bookings and never lie in the past. Spec: [Screens › Book a service](docs/screens.md#book-a-service), [Data model › Availability rules](docs/data-model.md#availability-rules).',
   '[{"id": "SLOT-102/API/AC1", "text": "`GET /api/services/{id}/specialists` → 200 with the specialists who offer the service, sorted by name."}, {"id": "SLOT-102/API/AC2", "text": "Specialists of an unknown or archived service → 404 `not_found`."}, {"id": "SLOT-102/API/AC3", "text": "Specialists with a malformed service id → 400 `validation_error`."}, {"id": "SLOT-102/API/AC4", "text": "`GET /api/availability` → 200 with the date and the slots; each slot''s start and end are in the spec''s UTC format."}, {"id": "SLOT-102/API/AC5", "text": "`GET /api/availability` → 200; slots start every 30 minutes within working hours, and a service may end exactly at closing time, not later."}, {"id": "SLOT-102/API/AC6", "text": "`GET /api/availability` → 200; times that overlap an active booking are left out, but a slot may start when a booking ends; cancelled bookings don''t block a time."}, {"id": "SLOT-102/API/AC7", "text": "`GET /api/availability` → 200 without past times: today only slots after the current time, a past date has none."}, {"id": "SLOT-102/API/AC8", "text": "`GET /api/availability` → 200 with no slots for a day without working hours."}, {"id": "SLOT-102/API/AC9", "text": "Availability with a missing or malformed parameter → 400 `validation_error`."}, {"id": "SLOT-102/API/AC10", "text": "Availability for an unknown or archived service, an unknown specialist, or a specialist who doesn''t offer the service → 404 `not_found`."}, {"id": "SLOT-102/UI/AC1", "text": "The booking page shows the service name and one choice per specialist who offers the service."}, {"id": "SLOT-102/UI/AC2", "text": "After picking a specialist and a date, the available times group shows that day''s free times, earliest first."}, {"id": "SLOT-102/UI/AC3", "text": "A day with no free times shows the empty-state message from the spec."}, {"id": "SLOT-102/UI/AC4", "text": "A clicked time is marked as selected; changing the date clears the selection."}, {"id": "SLOT-102/UI/AC5", "text": "The booking page of an unknown or archived service responds with HTTP 404."}]'::jsonb,
   'Paste the availability rules from the data model into your AI assistant and ask it for a table of edge cases with the input and the expected slots before it writes any code. Check every row against the spec yourself.',
   '{"ana": "SLOT-101 is merged, good start. Today it''s SLOT-102: a client picks a specialist and a day and sees the free times.", "kai": "Start from the availability rules in the data model. Every rule there has a test.", "noor": "Most calls to a salon are \"when are you free?\". This answers it without a phone call."}'::jsonb,
   '- Фича. Эталон:
  - `lib/time.ts`, `lib/catalog.ts`, `lib/availability.ts` (`candidateSlots`, `freeSlots`);
  - маршруты `api/services/[id]/specialists` и `api/availability`;
  - страница `book/[serviceId]` с `components/booking/*`.
- Что проверять:
  - **UTC.** `getDay()` и `setHours()` работают в локальном времени: у ученика восточнее или западнее UTC слоты сдвигаются или попадают не на тот день. CI в UTC, поэтому ошибка видна только в одном из двух мест. Правильно: `getUTCDay()` и смещения от полуночи UTC.
  - **ISO-день недели.** В расписании 1 = понедельник … 7 = воскресенье, в JS 0 = воскресенье. Воскресенье → 7 — классический off-by-one.
  - **«Влезает до закрытия»:** `start + duration <= end`. Ловит API AC5 (окрашивание, последний слот 15:00).
  - **Пересечение:** `a.start < b.end && b.start < a.end`. Касание концов — не пересечение (AC6 ждёт 11:00 свободным). Отменённые записи игнорируются: в seed такая во вторник в 15:30.
  - **Сейчас** — только через `now()`. С `new Date()` падает AC7, потому что часы тестов заморожены.
  - **Порядок валидации:** сначала формат (400), потом поиск (404). `2027-3-2` и `2027-02-30` — это 400.
  - **UI:** перезагрузка слотов и сброс выбора при смене специалиста или даты; `aria-pressed` у выбранного; у группы «Available times» есть имя.
- Хорошее решение: кандидаты считаются в одном месте и переиспользуются в SLOT-103 и SLOT-203; нет `new Date()` для «сейчас» и локальных геттеров; коды ответов и ошибок как в `docs/api.md`; шаг 30 минут и часы в константах, не размазаны по коду.
- Типичные ошибки:
  - **Слоты в браузере** (на клиент уходят чужие записи): утечка данных. API должен отдавать только свободное время.
  - Выборка записей только по `starts_at >= day` (упомянуть).
  - Запрос на каждый слот (N+1): для 16 слотов терпимо, но стоит комментария.
  - Ответ в `Date` или локальных строках вместо `toISOString()`.
  - `useEffect` без отмены предыдущего запроса: при быстрой смене даты видны устаревшие слоты.'),
  ('00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000011', 'SLOT-103',
   'Create a booking', 'feature', 3, 'slot-103-create-booking', '["SLOT-103"]'::jsonb,
   'Clients can see free times but can''t book one yet. Add the booking form and `POST /api/bookings`: a booked time disappears from the free times and the client lands on a confirmation page. A specialist can never be booked twice for the same time, even when two clients confirm at the same moment. Spec: [Screens › Book a service](docs/screens.md#book-a-service), [API › POST /api/bookings](docs/api.md#post-apibookings).',
   '[{"id": "SLOT-103/API/AC1", "text": "Booking a free time → 201 with the booking as in the spec: the name trimmed, the email lowercased, the end computed from the service duration, status active."}, {"id": "SLOT-103/API/AC2", "text": "After a booking → 201, its time disappears from availability."}, {"id": "SLOT-103/API/AC3", "text": "Booking the same time with the same specialist again → 409 `slot_taken`."}, {"id": "SLOT-103/API/AC4", "text": "A booking that overlaps another active booking of the same specialist but starts at a different time → 409 `slot_taken`."}, {"id": "SLOT-103/API/AC5", "text": "Simultaneous requests for the same time with the same specialist → exactly one 201, all others 409."}, {"id": "SLOT-103/API/AC6", "text": "A time that isn''t an offered slot → 400 `validation_error`: off the 30-minute grid, ending after closing, before opening, in the past, or not a date."}, {"id": "SLOT-103/API/AC7", "text": "A specialist who doesn''t offer the service → 400 `validation_error`."}, {"id": "SLOT-103/API/AC8", "text": "Invalid client details → 400 `validation_error`: a name that is blank or longer than 80 characters after trimming, an invalid email, or missing fields."}, {"id": "SLOT-103/API/AC9", "text": "An unknown or archived service, or an unknown specialist → 404 `not_found`."}, {"id": "SLOT-103/UI/AC1", "text": "The confirm button is disabled when the booking page opens, before a time is selected."}, {"id": "SLOT-103/UI/AC2", "text": "Booking a time opens the confirmation page with the service, the specialist and the time, and without the client''s email."}, {"id": "SLOT-103/UI/AC3", "text": "If the time was taken meanwhile, confirming shows the \"time taken\" alert from the spec, and the time disappears from the list."}, {"id": "SLOT-103/UI/AC4", "text": "An invalid email doesn''t create a booking: the client stays on the booking page, and the time stays free."}]'::jsonb,
   'Ask your AI assistant to point to the exact code that stops a second booking when two clients confirm the same time with the same specialist at the same moment, and to explain why it still holds under concurrency. If it can''t point to it, you''re not done.',
   '{"ana": "Free times are live. Today it''s SLOT-103, the last ticket of the sprint: a client books a time, and a specialist is never booked twice for the same time.", "kai": "Start with the double-booking rule. The conventions say where a rule like that has to live.", "noor": "A double booking means a client comes in and the specialist is busy, so they wait or leave. Zero double bookings is our promise to salons."}'::jsonb,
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
  - **Правка `0000_init.sql`** вместо новой миграции: CI на свежей базе проходит, любая существующая база ломается. Блокировать.
  - `drizzle-kit push` и миграция не закоммичена: проверить `drizzle/` в diff.
  - `endsAt` берётся от клиента, а не считается от длительности услуги.
  - Ответ сырой строкой БД (`starts_at` числом, нет `serviceName`).
  - Email клиента на `/bookings/[id]`: страница открыта всем по id.
  - Нативная проверка email без `noValidate`: тесты проходят, но ошибку дизайн-системы пользователь не видит.'),
  ('00000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000012', 'SLOT-201',
   'Sign in and My bookings', 'feature', 1, 'slot-201-sign-in', '["SLOT-201"]'::jsonb,
   'Clients have no account, so they can''t come back to the visits they booked. Turn on sign-up and sign-in with email and password, link bookings made while signed in to the account, and add the My bookings page with the client''s own bookings. Signed-out clients are sent to Sign in. Spec: [Screens › Sign up and sign in](docs/screens.md#sign-up-and-sign-in), [Screens › My bookings](docs/screens.md#my-bookings), [API › Auth](docs/api.md#auth).',
   '[{"id": "SLOT-201/API/AC1", "text": "Sign-up with email and password → 200 and starts a session: `GET /api/auth/get-session` → 200 with the new user''s name and email."}, {"id": "SLOT-201/API/AC2", "text": "Sign-up with a password shorter than 8 characters → a 4xx error (the spec doesn''t fix the code)."}, {"id": "SLOT-201/API/AC3", "text": "Sign-in with a wrong password → a 4xx error; with the right one → 200, and `GET /api/me/bookings` then → 200."}, {"id": "SLOT-201/API/AC4", "text": "`GET /api/me/bookings` without a session → 401 `unauthorized`."}, {"id": "SLOT-201/API/AC5", "text": "For a new account, `GET /api/me/bookings` → 200 with an empty list."}, {"id": "SLOT-201/API/AC6", "text": "`GET /api/me/bookings` lists bookings made while signed in, earliest first, with their service, specialist and status."}, {"id": "SLOT-201/API/AC7", "text": "`GET /api/me/bookings` lists only the client''s own bookings: not other accounts'' bookings, and not ones made while signed out with the same email."}, {"id": "SLOT-201/API/AC8", "text": "Sign-out → 200; after it, `GET /api/me/bookings` → 401."}, {"id": "SLOT-201/UI/AC1", "text": "Signed out, My bookings redirects to the Sign in page, and the nav shows Sign in."}, {"id": "SLOT-201/UI/AC2", "text": "Creating an account opens My bookings with its empty state, and the nav shows My bookings and Sign out."}, {"id": "SLOT-201/UI/AC3", "text": "A password that is too short shows the error from the spec, and the client stays on the sign-up page."}, {"id": "SLOT-201/UI/AC4", "text": "Signing up with an email that is already registered shows the alert from the spec."}, {"id": "SLOT-201/UI/AC5", "text": "Wrong credentials show the alert from the spec; the right ones lead to My bookings."}, {"id": "SLOT-201/UI/AC6", "text": "My bookings lists the client''s bookings earliest first, with their date, time and status."}, {"id": "SLOT-201/UI/AC7", "text": "The booking form is prefilled with the signed-in client''s name and email."}, {"id": "SLOT-201/UI/AC8", "text": "Sign out leads to the Services page, and the nav shows Sign in again."}]'::jsonb,
   'Better Auth is already set up in this project. Tell your AI assistant that up front and point it to `AGENTS.md`, or it may reinstall the library or write its own auth. Then ask for the smallest change that turns on email and password.',
   '{"ana": "Sprint 1 is done: clients can book a visit. This sprint is about managing bookings. Today it''s SLOT-201: accounts and My bookings.", "kai": "Auth is already wired in the scaffold. Read the Auth section of the API spec before you add anything.", "noor": "Clients want to see what they''ve booked without calling the salon to ask."}'::jsonb,
   '- Фича. Эталон:
  - `emailAndPassword: { enabled: true }` в `lib/auth.ts`;
  - миграция `0002_booking_owner` (`bookings.user_id` и индекс);
  - `lib/session.ts`, `lib/auth-client.ts`, `GET /api/me/bookings`;
  - страницы `sign-up`, `sign-in`, `my-bookings`; шапка с сессией; предзаполнение формы записи.
- Что проверять:
  - **Better Auth уже подключён.** Серверная настройка — одна строка. Ученики и AI переустанавливают библиотеку, генерируют схему заново, добавляют второй обработчик или переходят на Auth.js. Diff не должен трогать `auth-schema.ts`.
  - **Сессия на сервере:** `auth.api.getSession({ headers: await headers() })`, одинаково в route handler и server component.
  - **Привязка записей** — изменение схемы и миграция (`user_id`, nullable). Записи без входа не привязываются даже при том же email (API AC7). Поиск по email отдал бы чужие записи любому, кто зарегистрируется на этот адрес.
  - **Rate limit.** Better Auth ограничивает вход в production-сборке, тесты идут с `SLOTLY_AUTH_RATE_LIMIT=off`. Если переписать `lib/auth.ts` и потерять строку `rateLimit`, в CI будут случайные 429.
  - **Шапка после входа и выхода** перерисовывается (`router.refresh()`), иначе в навигации остаётся «Sign in».
  - **Тексты ошибок.** Коды Better Auth переводятся в тексты из `docs/screens.md`: `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`, `INVALID_EMAIL_OR_PASSWORD`, `PASSWORD_TOO_SHORT`.
  - drizzle-kit для SQLite генерирует FK без `ON DELETE SET NULL`. В MVP безвредно (пользователи не удаляются), знать полезно.
- Хорошее решение: однострочное изменение auth-конфига без перегенерации схемы; миграция для `user_id`; записи привязываются только при входе; API без сессии — 401, страница — redirect на сервере.
- Типичные ошибки:
  - My bookings по `client_email = session.user.email` вместо `user_id`.
  - `GET /api/me/bookings` без сессии отдаёт 200 и `[]` вместо 401.
  - Сессия проверяется только на странице, не в API.
  - Клиентский redirect (`useEffect` + `router.push`): контент мелькает. Лучше `redirect()` в server component.
  - Своя таблица пользователей или своё хеширование рядом с Better Auth.
  - **`.env` с `BETTER_AUTH_SECRET` в коммите.** Блокировать.
  - Новые плагины после `nextCookies()`: он должен оставаться последним.'),
  ('00000000-0000-4000-8000-000000000202', '00000000-0000-4000-8000-000000000012', 'SLOT-202',
   'Cancel a booking', 'code_review', 2, 'kai/cancel-booking', '["SLOT-202"]'::jsonb,
   'Kai opened a pull request that lets clients cancel a booking from its page. Review it: the tests on the PR are red. Fix the PR so a cancelled booking is cancelled everywhere and its time can be booked again, and make cancellation reachable from My bookings. Spec: [Screens › Cancel a booking](docs/screens.md#cancel-a-booking), [API › POST /api/bookings/{id}/cancel](docs/api.md#post-apibookingsidcancel).',
   '[{"id": "SLOT-202/API/AC1", "text": "`POST /api/bookings/{id}/cancel` by the owner → 200 with the same booking, status `cancelled`."}, {"id": "SLOT-202/API/AC2", "text": "After a cancel → 200, `GET /api/me/bookings` shows the booking as cancelled, its time is back in availability, and booking that time again → 201."}, {"id": "SLOT-202/API/AC3", "text": "The same time can be booked (201) and cancelled (200) twice in a row, then booked again → 201."}, {"id": "SLOT-202/API/AC4", "text": "Cancelling an already cancelled booking → 200, and the status stays `cancelled`."}, {"id": "SLOT-202/API/AC5", "text": "Cancelling without a session → 401 `unauthorized`."}, {"id": "SLOT-202/API/AC6", "text": "Cancelling someone else''s or an unknown booking → 404 `not_found`; the owner''s booking stays active."}, {"id": "SLOT-202/UI/AC1", "text": "On the booking page, the cancel button changes the status from Active to Cancelled, and the button disappears."}, {"id": "SLOT-202/UI/AC2", "text": "After cancelling, the time is offered again when booking the same service with the same specialist on that day."}, {"id": "SLOT-202/UI/AC3", "text": "The cancel link of a booking in My bookings opens that booking''s page, which shows the cancel button."}]'::jsonb,
   'Run `npm test -- --ticket SLOT-202` first. Then give your AI assistant Kai''s diff, the failing criteria and the spec, and ask it to explain each failure. Check every explanation in the code yourself before you change anything.',
   '{"ana": "Accounts are in. Today it''s SLOT-202: Kai opened a PR that adds cancellation. Review it and get it ready to merge.", "kai": "My PR is up, but the tests on it are red and I can''t see why. Start from the failing criteria, not from my code.", "noor": "A client who can''t cancel just doesn''t show up. Every cancelled visit should go back to the salon as a free time."}'::jsonb,
   '- Тикет — ревью и исправление чужого PR, а не новая фича.
- **PR Kai.** Ветка `kai/cancel-booking` = v4 + один коммит `faa35e6` от Kai «feat: cancel booking from booking page». Коммит добавляет 4 новых файла:
  - `app/api/bookings/[id]/cancel/route.ts`;
  - `app/my-bookings/[id]/page.tsx`;
  - `components/account/CancelBookingButton.tsx`;
  - `lib/cancel-booking.ts`.
- **Ошибка в PR.**
  - Отмена пишет `cancelled_at`, но не меняет `status`.
  - Ответ эндпоинта и страница записи Kai показывают «Cancelled» по `cancelled_at`, а в базе запись остаётся `active`.
  - Список My bookings, availability, проверка пересечений и частичный уникальный индекс считают запись активной.
  - Из списка на страницу записи ссылки нет.

| Падает на PR Kai | Что видно |
| --- | --- |
| API AC2 | My bookings возвращает `active`, время занято |
| API AC3 | Повторная запись на то же время — 409 |
| UI AC2 | Времени нет в выборе слотов |
| UI AC3 | Отмена недоступна из My bookings |

- **На PR Kai проходят:** API AC1 (проверяет только ответ POST), UI AC1 (страница открывается по прямому URL), API AC4–AC6.
- Хорошее исправление:
  - запись сохраняет `status = ''cancelled''` (`cancelled_at` остаётся для аудита);
  - отображение читает `status`;
  - в элементе активной записи в My bookings есть ссылка «Cancel booking» → `/my-bookings/{id}`;
  - сохранены идемпотентность (повторная отмена — 200 без изменений) и проверка владельца (чужая запись — 404, не 403);
  - запись не удаляется, история остаётся.
- Что ещё смотреть:
  - Ученик правит PR Kai, а не пишет отмену заново рядом. Дублирующий второй эндпоинт или вторая функция — замечание.
  - Ревью в PR: хорошо, если ученик объясняет Kai причину (состояние в двух полях, источник правды — `status`, см. `docs/data-model.md`).
  - Если в SLOT-103 индекс сделали не частичным, AC2 и AC3 упадут и после исправления. Причина в миграции SLOT-103: нужна новая миграция, старую не править.
- Типичные ошибки:
  - Чинить вывод (показывать «Cancelled» по `cancelled_at` везде) вместо записи статуса: время остаётся занятым.
  - Удалять запись при отмене: пропадает история, ломается «Cancelled» в списке.
  - Убирать `cancelled_at`.
  - Возвращать 403 для чужой записи.
  - Ссылка «Cancel booking» и у отменённых записей: в docs действия только у активных.
- Запуск: `npm test -- --ticket SLOT-202`. В ветке нет номера, CI берёт тикет из заголовка PR — в нём должен быть `SLOT-202`.'),
  ('00000000-0000-4000-8000-000000000203', '00000000-0000-4000-8000-000000000012', 'SLOT-203',
   'Reschedule a booking', 'feature', 3, 'slot-203-reschedule', '["SLOT-203"]'::jsonb,
   'Clients want to move a visit without calling the salon. From My bookings, a client picks another free time and the same booking moves there, with the same service and specialist. A visit can''t be changed less than 2 hours before it starts. Spec: [Screens › Reschedule](docs/screens.md#reschedule), [API › PATCH /api/bookings/{id}](docs/api.md#patch-apibookingsid).',
   '[{"id": "SLOT-203/API/AC1", "text": "`PATCH /api/bookings/{id}` to a free time → 200 with the same booking id, service and specialist, the new start and end, status active; the old time is free again and the new one is taken."}, {"id": "SLOT-203/API/AC2", "text": "A move to a time that overlaps only the booking''s own current interval → 200 with the requested new start."}, {"id": "SLOT-203/API/AC3", "text": "A move to a time taken by another active booking → 409 `slot_taken`."}, {"id": "SLOT-203/API/AC4", "text": "A new time that isn''t an offered slot → 400 `validation_error`: off the grid, ending after closing, in the past, or not a date."}, {"id": "SLOT-203/API/AC5", "text": "A booking whose current start is less than 2 hours away → 422 `too_late`, whatever the new time, even an invalid one."}, {"id": "SLOT-203/API/AC6", "text": "A booking whose current start is exactly 2 hours away can still be moved → 200 with the requested new start."}, {"id": "SLOT-203/API/AC7", "text": "A move of a cancelled booking → 400 `validation_error`."}, {"id": "SLOT-203/API/AC8", "text": "A move without a session → 401 `unauthorized`; someone else''s or an unknown booking → 404 `not_found`; the booking keeps its time."}, {"id": "SLOT-203/UI/AC1", "text": "The Reschedule link in My bookings opens a page with the booking''s current time; after picking and confirming a new time, the client is back in My bookings and sees the new time."}, {"id": "SLOT-203/UI/AC2", "text": "A booking that starts in less than 2 hours is listed in My bookings without a Reschedule link."}]'::jsonb,
   'First add one rule to `AGENTS.md` that you kept repeating to your AI assistant this sprint, so it doesn''t need reminding. Then ask it for one test case per step of the order of checks in `docs/api.md` before it writes the logic, and compare each case with the spec yourself.',
   '{"ana": "Cancellation is merged. Today it''s SLOT-203, the last ticket of the sprint: rescheduling, with a 2-hour cutoff.", "kai": "Start with the order of checks in the API spec. It decides which error the client sees.", "noor": "Moving a visit should take a client a few seconds, not a phone call to the salon."}'::jsonb,
   '- Фича. Эталон:
  - `rescheduleBooking`, `canReschedule`, `findOwnedBooking` в `lib/bookings.ts`;
  - `PATCH /api/bookings/[id]`;
  - страница `my-bookings/[id]/reschedule` с `RescheduleForm`; ссылка «Reschedule» в `BookingItem`.
- Что проверять:
  - **Порядок проверок — часть спеки:** auth → существует и своя → отменена → слишком поздно → новое время валидно → свободно.
    - API AC5 шлёт время вне сетки для поздней записи и ждёт 422, поэтому «сначала валидировать тело» падает.
    - Битое тело (`"soon"`) тоже проверяется после «too late».
  - **2 часа от *текущего* начала**, не от нового. Ровно 2 часа разрешены (`>=`), с `>` падает API AC6.
  - **Запись не мешает сама себе.** Перенос 11:00–12:00 на 11:30 пересекается только со своим старым интервалом (API AC2). Проверке пересечений нужно «игнорировать этот id». Частичный индекс не мешает: строка обновляется на месте.
  - **Update, не cancel + create.** Иначе меняется id (API AC1 проверяет тот же) и в My bookings остаётся отменённый двойник.
  - **Переиспользование:**
    - валидность слота — код SLOT-102/103, 409 — маппинг из SLOT-103;
    - услуга могла быть архивирована после записи: услугу записи грузить без фильтра `isActive`.
  - **UI.**
    - «Reschedule» скрывается при `< 2h` на сервере через `now()`, форма всё равно обрабатывает 422.
    - Слоты берутся из `GET /api/availability`, который не знает о переносимой записи. Это принято: самопересечение решает API.
  - **Часы тестов:** «сегодня» — понедельник 10:00 (`SLOTLY_NOW`). С `Date.now()` API AC5 и AC6 зависят от реальной даты.
- Хорошее решение: правила и их порядок в одной функции, route handler тонкий; константа вроде `RESCHEDULE_CUTOFF_MIN`, не магическое `7200000`; после переноса тот же id, старое время свободно; проверка и обновление в одной транзакции.
- Типичные ошибки:
  - `new Date()` вместо `now()`.
  - Сравнение ISO-строк или локального времени вместо меток времени.
  - Перенос отменённой (API AC7) или чужой записи (должно быть 404, не 403).
  - Нет транзакции; нарушение уникальности не переводится в 409.
  - Клиент может прислать `endsAt` или `specialistId`.')
on conflict (code) do update set
  sprint_id = excluded.sprint_id,
  title = excluded.title,
  type = excluded.type,
  position = excluded.position,
  branch_name = excluded.branch_name,
  test_suite = excluded.test_suite,
  description = excluded.description,
  acceptance_criteria = excluded.acceptance_criteria,
  ai_tip = excluded.ai_tip,
  standup_skeleton = excluded.standup_skeleton,
  review_notes = excluded.review_notes;
