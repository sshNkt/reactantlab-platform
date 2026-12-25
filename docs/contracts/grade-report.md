# Контракт отчёта grade-report

Версия `reactantlab.grade-report/2` (RL-05, 22.11.2026): добавлено обязательное поле `pull_request` — связь прогона с PR берётся из отчёта, а не из `workflow_run.pull_requests`. Эталон переходит на `/2` в SL-08.

Контракт между платформой и эталоном Slotly. Отчёт формирует эталон (отдельной задачей), платформа только читает.

Workflow `grade` (`.github/workflows/grade.yml`) кладёт артефакт с именем `grade-report`, внутри файл `grade-report.json`:

```json
{
  "schema": "reactantlab.grade-report/2",
  "ticket": "SLOT-102",
  "head_sha": "77e6186…",
  "tested_sha": "191186e…",
  "run": { "id": 44156966659, "attempt": 1 },
  "pull_request": { "number": 12, "base_ref": "main", "base_sha": "a1b2c3d…", "head_sha": "77e6186…" },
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

- `schema` — версия контракта; другая версия отчёт не засчитывает. Действует `reactantlab.grade-report/2`; отчёты `/1` платформа не принимает (в них нет связи с PR).
- `ticket` — тикет, по которому выбраны наборы, или `null` (только каркас).
- `head_sha` — коммит головы PR (`github.event.pull_request.head.sha`); `tested_sha` — коммит, на котором шли тесты (пробное слияние, `GITHUB_SHA`).
- `run` — `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`.
- `pull_request` (обязательно, с версии `/2`) — PR, который запустил прогон, из события `pull_request` самого прогона:
  - `number` — `github.event.pull_request.number`, целое ≥ 1;
  - `base_ref` — `github.event.pull_request.base.ref` (имя ветки, например `main`);
  - `base_sha` — `github.event.pull_request.base.sha` (коммит базы, из которого эталон восстанавливает тесты);
  - `head_sha` — `github.event.pull_request.head.sha`; равен полю `head_sha` верхнего уровня.
  Прогон не по событию `pull_request` отчёт с этим полем не пишет: такой отчёт платформа отклоняет (`no_report`).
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
  - `workflow_run.event` = `pull_request` (прогоны по `push` не засчитываются: шаблон восстанавливает тесты из base только на `pull_request`; сверка запрашивает список прогонов с параметром `event=pull_request`: https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow);
  - `pull_request.number` = номер PR, привязанного к тикету (для позднего `passed` — номер слитого PR, `merged_pr_number`); `workflow_run.pull_requests` доказательством связи не считается (по документации GitHub там открытые PR с той же головой или веткой, не обязательно запустившие прогон);
  - `pull_request.base_ref` = `main`;
  - `pull_request.head_sha` = `head_sha` отчёта = `workflow_run.head_sha` = текущая голова привязанного PR (для позднего `passed` — голова слитого PR, `merged_head_sha`); `tested_sha` — коммит пробного слияния и с головой не сравнивается;
  - `ticket` = тикет, к которому привязан PR;
  - схема валидна;
  - PR не меняет файлы в `.github/` и `tests/`, а также `package.json` и `package-lock.json` в корне (иначе отчёт не засчитывается, `block_reason = tests_or_ci_modified`, плашка на тикете). Переименования учитываются: считаются и новый, и прежний путь файла.
- Прогон с `conclusion = cancelled` не считается попыткой и не меняет результат.
- Нет артефакта или он невалиден — результат `error` с `kind = "no_report"` (вид известен только платформе, эталон его не пишет).
  - Без валидного отчёта номера PR нет, поэтому `no_report` записывается, только если с головой прогона ровно один тикет в работе, валидного отчёта этого PR среди прогонов той же головы нет, и он не перезаписывает уже засчитанный результат того же PR и головы (кроме блокировки `tests_or_ci_modified`: её вердикт от отчёта не зависит).
  - Прогон без отчёта хранится отдельно от порядка подтверждённых прогонов (`no_report_run_id` / `no_report_run_attempt`, не `last_run_*`): валидный прогон той же головы с меньшим id, пришедший после него, засчитывается. Решение «не перезаписывать результат того же PR и головы» принимает база под блокировкой (`ticket_apply_run`); проверка в коде только экономит вызовы GitHub. Каждый засчитанный прогон без отчёта — попытка (`attempts + 1`), повтор того же прогона ничего не добавляет.
  - Прогон, отчёт которого называет другой PR или базу не `main`, ничего не записывает (ни попытку, ни `last_run_id`), чтобы не спрятать верный прогон той же головы.
- Засчитанный отчёт записывается в `ticket_runs.tests_result`, `attempts + 1`.

## Блокировка и попытки

Заблокированный прогон (`block_reason = tests_or_ci_modified`) **не считается попыткой**: `attempts` не растёт. Прогон при этом помечается обработанным (`last_run_id` / `last_run_attempt`), чтобы сверка не брала его снова. Артефакт скачивается до проверки файлов (номер PR известен только из отчёта, поле `pull_request`), но при блокировке результат отчёта не используется. В ленту один раз на пару (run id, attempt) пишется «Tests not counted on SLOT-NNN: tests or CI changed».

**Блокировки RL-30.** Кроме `tests_or_ci_modified` есть `secret_in_code` и `diff_outside_ticket`; решение одно на все пути (webhook, сверка, поздний проход слитого PR), по одному чтению файлов PR (List pull request files: `filename`, `status`, `previous_filename`, `changes`, `patch`). Порядок причин, если их несколько: `secret_in_code` → `tests_or_ci_modified` → `diff_outside_ticket`; записывается одна. Секрет ищется только в добавленных строках `patch` (известные форматы ключей) и по имени файла (`.env*` кроме `.env.example/.sample/.template`, `*.pem`, `*.key`; удалённый файл не в счёт); файл без `patch` пропускается без блокировки (в лог только `secret_scan_skipped`, без путей). Найденное значение нигде не хранится и не логируется: в `tests_result.block_detail` лежат только пути (`paths`), число (`count`) и предел (`limit`). RL-68: у `tests_or_ci_modified` в `block_detail` тоже пути защищённых файлов PR (до 20, `count` — настоящее число, `limit` null) и признак `restorable` (все эти файлы есть в main: в PR они `modified`/`removed`/`changed`, не добавлены и не переименованы; путь не обрезан). Если список файлов PR обрезан, `block_detail` нет (пути неизвестны); так же в отчётах до RL-68. Миграции нет: SQL `block_detail` не проверяет. «Вне тикета» — файлы PR вне масок тикета (`tickets.scope_paths`, `*` внутри папки, `**` любая вложенность), блок при числе файлов больше `tickets.outside_limit` (по умолчанию 3); `.github/`, `tests/`, `package.json`, `package-lock.json` не считаются; переименование — один файл (новый путь), удаление считается; без масок проверки нет. Факт блокировки хранится в `ticket_blocks` (только добавление; уникально по ticket_run_id + head_sha + reason; пути `paths` — из `block_detail`, теперь для всех трёх причин, а не только для двух; у `tests_or_ci_modified` с обрезанным списком файлов PR путей нет) и не зависит от `reviews.block_reason`, который перезаписывается новым прогоном. Лента: `tests_blocked` с `params.reason`.

## Слияние без зелёного отчёта

Тикет закрывается слиянием только если последний засчитанный отчёт относится к голове слитого PR (`head.sha` из события `closed`) и его выведенный статус — `passed` без `block_reason`. Иначе (failed, error, no_report, блокировка, отчёта нет) тикет остаётся `in_progress`, привязка PR снимается (новый PR привяжется; побеждает PR с большим номером), день не растёт, следующий тикет остаётся закрытым; в ленту пишется `merged_unpassed` (`pr`, `ticket`, `head_sha`, один раз на PR). Слитый PR запоминается в самом прохождении тикета (`ticket_runs.merged_head_sha`, `merged_pr_number`; строка ленты — только история): пока нового PR нет, отчёт именно этой головы остаётся текущим для показа (шаг Tests красный при failed / error / блокировке); при привязке нового PR и при `done` запись очищается. Поздний `passed`: если прогон `grade` ровно для этой головы позже даст `passed` (событие `workflow_run` или сверка) и `pull_request.number` отчёта = `merged_pr_number`, `pull_request.base_ref` = `main`, тикет закрывается обычным слиянием. Для такого прогона правило «PR открыт» заменяется на «PR слит, из этого репозитория, голова = `run.head_sha`»; файлы проверяются по этому же PR.

## Закрытие PR без слияния

Привязан последний (по номеру) открытый PR тикета. Если привязанный PR закрыт без слияния, привязывается оставшийся открытый PR этого же тикета (по правилу ветки или заголовка, только из этого репозитория, наибольший номер); если такого нет, привязка снимается и тикет остаётся `in_progress`. Слитый без `passed` PR в историю уходит и обратно не привязывается.

## Известные ограничения

- Отчёт пишет workflow в репозитории ученика. Платформа до засчёта сама проверяет происхождение: `workflow_run.path` = `.github/workflows/grade.yml`, `event` = `pull_request`, а PR с номером из отчёта по данным GitHub (`getPull`) имеет `head.sha` = `workflow_run.head_sha`, `head.ref` = `workflow_run.head_branch`, base `main`, head и base — репозиторий ученика. Остаточный риск: тесты выполняют код ученика, и он может повлиять на содержимое отчёта во время прогона; изменённые тесты и CI отсекает блокировка `tests_or_ci_modified`, полностью исключить подмену изнутри прогона платформа не может.
- Окно между проверкой головы и чтением файлов PR: платформа сначала берёт PR (`getPull`) и сверяет голову с коммитом прогона, затем читает список файлов (`listPullFilePaths`). Если между этими двумя запросами в PR пришёл новый коммит, список файлов может относиться к более новой голове, чем прогон. Принято: новая голова получит своё событие `synchronize` и свой прогон, а результат для устаревшей головы на экране не показывается (`ticket_runs.head_sha` уже другой).
- Проверка путей смотрит только корневые `package.json` и `package-lock.json`; такие файлы в подпапках не блокируют.
