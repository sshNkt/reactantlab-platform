# Контракт отчёта grade-report

Контракт между платформой и эталоном Slotly. Отчёт формирует эталон (отдельной задачей), платформа только читает.

Workflow `grade` (`.github/workflows/grade.yml`) кладёт артефакт с именем `grade-report`, внутри файл `grade-report.json`:

```json
{
  "schema": "reactantlab.grade-report/1",
  "ticket": "SLOT-102",
  "head_sha": "77e6186…",
  "tested_sha": "191186e…",
  "run": { "id": 44156966659, "attempt": 1 },
  "suites": ["scaffold", "SLOT-101", "SLOT-102"],
  "status": "failed",
  "error": null,
  "started_at": "2027-01-11T14:32:05Z",
  "duration_ms": 23410,
  "criteria": [
    { "id": "SLOT-102/API/AC2", "suite": "SLOT-102", "kind": "api",
      "title": "AC2: …", "status": "failed",
      "expected": "200 []", "got": "500", "duration_ms": 412 }
  ]
}
```

## Поля

- `schema` — версия контракта; другая версия отчёт не засчитывает.
- `ticket` — тикет, по которому выбраны наборы, или `null` (только каркас).
- `head_sha` — коммит головы PR (`github.event.pull_request.head.sha`); `tested_sha` — коммит, на котором шли тесты (пробное слияние, `GITHUB_SHA`).
- `run` — `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`.
- `status`: `passed` | `failed` | `error`. `error` — проверка не дошла до тестов или у тикета нет прогнанных критериев: `error = { "kind": "build_failed" | "server_failed" | "unknown_ticket" | "no_tests" | "internal", "message": "<до 200 символов>" }`, `criteria` пустой (кроме `no_tests`: там критерии есть, но у текущего набора все `skipped`). Иначе `error = null`.
- Правила `status`:
  - `failed` — есть хотя бы один критерий `failed` (в любом наборе);
  - `passed` — только если у набора `ticket` есть хотя бы один критерий `passed` и нет ни одного `failed` (при `ticket = null` «текущий набор» — `scaffold`);
  - если у текущего набора нет ни одного прогнанного критерия (все `skipped` или их нет) — `status = error`, `error.kind = no_tests`, эталон пишет это сам.
- Платформа не доверяет полю `status` отчёта: она сама выводит его по этим правилам из `criteria` (`lib/grading/derive-status.ts`); при `error` от эталона берёт его как есть (`error` приоритетнее вывода по `criteria`).
- `criteria[].id` — `<набор>/<API|UI>/AC<n>` из префикса `AC<n>:` в названии теста (scaffold → `scaffold/API/AC1`). Один тест — один критерий.
- `criteria[].kind`: `api` | `ui`. `criteria[].status`: `passed` | `failed` | `skipped`.
- `expected` / `got` — короткие строки, только при `failed`, иначе `null`.

## Лимиты

- `expected`, `got`, `title`, `error.message` — не длиннее 200 символов.
- Критериев не больше 200; файл не больше 256 КБ.
- Артефакт загружается всегда (`if: always()`).

## Как платформа использует отчёт

По событию `workflow_run` completed:

- Артефакт ищется через List workflow run artifacts (фильтр `name=grade-report`) и скачивается через Download an artifact (302 на zip, ссылка живёт 1 минуту; если она истекла, при скачивании будет ошибка хранилища — тогда повторить запрос ссылки; 410 — артефакт истёк или удалён). Право GitHub App — Actions: read.
  - https://docs.github.com/en/rest/actions/artifacts#list-workflow-run-artifacts
  - https://docs.github.com/en/rest/actions/artifacts#download-an-artifact
  - https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps
- Отчёт засчитывается, только если:
  - `workflow_run.path` = `.github/workflows/grade.yml`;
  - `head_sha` отчёта = `workflow_run.head_sha` = текущая голова привязанного PR;
  - `ticket` = тикет, к которому привязан PR;
  - схема валидна;
  - PR не меняет файлы в `.github/` и `tests/`, а также `package.json` и `package-lock.json` в корне (иначе отчёт не засчитывается, `block_reason = tests_or_ci_modified`, плашка на тикете). Переименования учитываются: считаются и новый, и прежний путь файла.
- Прогон с `conclusion = cancelled` не считается попыткой и не меняет результат.
- Нет артефакта или он невалиден — результат `error` с `kind = "no_report"` (вид известен только платформе, эталон его не пишет).
- Засчитанный отчёт записывается в `ticket_runs.tests_result`, `attempts + 1`.

## Блокировка и попытки

Заблокированный прогон (`block_reason = tests_or_ci_modified`) **не считается попыткой**: `attempts` не растёт. Прогон при этом помечается обработанным (`last_run_id` / `last_run_attempt`), чтобы сверка не брала его снова; артефакт не скачивается. В ленту один раз на пару (run id, attempt) пишется «Tests not counted on SLOT-NNN: tests or CI changed».

## Известные ограничения

- Окно между проверкой головы и чтением файлов PR: платформа сначала берёт PR (`getPull`) и сверяет голову с коммитом прогона, затем читает список файлов (`listPullFilePaths`). Если между этими двумя запросами в PR пришёл новый коммит, список файлов может относиться к более новой голове, чем прогон. Принято: новая голова получит своё событие `synchronize` и свой прогон, а результат для устаревшей головы на экране не показывается (`ticket_runs.head_sha` уже другой).
- Проверка путей смотрит только корневые `package.json` и `package-lock.json`; такие файлы в подпапках не блокируют.
