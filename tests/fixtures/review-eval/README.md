# Набор оценки AI-ревью Ana (SL-04)

12 случаев: 11 PR из slotly-reference (ветки `eval/sl04-*`) и 08b (второй коммит ветки 08-m1 как повторное ревью с `previousFrom`). Используется в RL-19 (прогон модели) и в `tests/review-eval-fixtures.test.ts` (детерминированная проверка без сети).

Случай 11-d1 (ветка `eval/sl04-11-d1-101-archived-deleted`, SLOT-101, база v0): архивные услуги удалены из `db/seed-data.ts` вместо фильтра по `isActive`; grade 12/12, блокировок нет, ждём `robustness` в needs_attention (required).

- `tickets/SLOT-10x.json` — тексты тикета как в `TicketContent` плюс `type`, `scopeMasks`, `outsideLimit`; берутся из миграций `20261124120000_rl03_ticket_content.sql` и `20261204130000_rl30_ticket_scope.sql`.
- `<id>/case.json` — тикет, тег базы, ветка, полный SHA head, grade, `previousFrom`, `expected`.
- `<id>/pr.diff` — `git diff <база>...<head>` (то, что GitHub отдаёт как diff PR).
- `<id>/files.json` — `PullFiles` (как «List pull request files»: status, changes, patch без заголовков).

`expected` (ожидания пайплайна и `mustFlag`/`mustNotFlag`/`keyIssue`/`required`) нужен только для проверки результата. В промпт он не попадает: прогон берёт diff, файлы, тикет и `previous`.

## Пересоздать

Нужна локальная копия slotly-reference с ветками `origin/eval/sl04-*` и тегами `v0..v2` (только чтение, без checkout):

    git -C <slotly-reference> fetch origin
    node tests/fixtures/review-eval/export.mjs <путь/к/slotly-reference>   # путь обязателен, значения по умолчанию нет

Скрипт использует только локальный git и файлы миграций; сеть и ключи не нужны. Новый SHA в `case.json` означает, что ветка изменилась: пересмотрите `expected`.
