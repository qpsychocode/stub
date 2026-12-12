# API тикетов STUB

В чате можно написать «Создай тикет “Проверить авторизацию”, перенеси T-014 в работу и поставь первым». STUB подсказывает агенту команды в каждом запросе. Права действуют в пределах проекта, к которому привязан чат или терминал.

## Подключение

**Агент или терминал внутри STUB.** Локальный процесс получает `STUB_API_URL` (включает `/v1`), `STUB_API_TOKEN` и `STUB_PROJECT_ID`. Первый запрос `GET $STUB_API_URL` с заголовком `Authorization: Bearer $STUB_API_TOKEN` вернёт проект, список операций, статусы и примеры JSON. Ключ действует до завершения вызова агента или выхода из терминала. Дочерние процессы могут наследовать его. Запускайте в проекте только доверенные команды.

**Внешний агент на том же компьютере.** Откройте нужный проект в STUB. Передайте агенту этот текст.

> Найди ticket-api.json в папке данных работающего STUB. В Windows это %APPDATA%\STUB, на macOS ~/Library/Application Support/STUB. Прочитай connect, укажи своё имя в body.name и выполни локальный запрос по указанным method, url и headers. Дождись подтверждения. Проверь project в ответе. Используй token только в заголовке Authorization: Bearer для запросов к этому же адресу STUB. Не выводи ключ в ответ, историю команд или файлы. Список операций получи запросом GET по полю url из корня файла.

STUB покажет название проекта и имя, которое указал клиент. Подтверждайте только свои запросы. Доступ на 15 минут охватывает все тикеты указанного проекта, даже если вы переключитесь на другую вкладку. Для другого проекта потребуется новое разрешение. Выход из STUB завершит все подключения. При следующем запуске перечитайте файл, порт меняется.

**SSH, Docker и чаты без доступа к локальному HTTP.** Для создания и правки тикетов в чате агент может использовать команду из `host.tickets`. Ключ HTTP в удалённый процесс не передаётся. Для SSH и Docker STUB покажет изменения и запросит подтверждение. Команда применяется только в последней строке ответа, один раз за ход. В пакете от 1 до 20 операций. Ошибка в одной из них отменяет весь пакет. В чате остаются номера тикетов и статусы. Для чтения всей доски нужен доступ к локальному HTTP.

## Запросы

Все пути ниже указаны относительно `STUB_API_URL`. Для записи используйте `Content-Type: application/json`. Сервер слушает только `127.0.0.1`.

| Метод и путь | Результат |
| --- | --- |
| `GET /` | Версия API, проект, доступные операции, примеры |
| `GET /tickets` | `{"tickets":[...]}` в порядке колонок и карточек |
| `GET /tickets?status=doing` | Тикеты в работе |
| `GET /tickets/T-014` | Карточка по номеру или внутреннему `id` |
| `POST /tickets` | Созданная карточка, код 201 |
| `PATCH /tickets/T-014` | Изменённая карточка, код 200 |

Статусы — `todo` (не начато), `doing` (в работе) и `done` (завершено). При создании нужен `title` длиной до 500 символов. По умолчанию новая карточка попадает в конец `todo`. Поле `body` содержит описание. При переносе в другую колонку карточка по умолчанию попадёт в конец. Укажите `position: 0`, чтобы поставить её первой. Можно изменить одну только позицию в текущей колонке.

Ответ содержит `id`, `key`, `title`, `body`, `status`, `createdAt` и `updatedAt`. Метки времени указаны в миллисекундах Unix. В `PATCH` можно передать `ifUpdatedAt` из предыдущего ответа. Если за это время карточку изменили, STUB вернёт 409. Перечитайте её и учтите новые правки. При совпадении номеров используйте `id`. Операций удаления, чтения переписки и смены проекта в этом API нет.

### Пример в PowerShell внутри STUB

```powershell
$api = $env:STUB_API_URL
$headers = @{ Authorization = "Bearer $env:STUB_API_TOKEN" }
Invoke-RestMethod -Uri $api -Headers $headers
$body = @{title='Проверить авторизацию'; body='Проверить вход по почте'} | ConvertTo-Json
$card = Invoke-RestMethod -Method Post -Uri "$api/tickets" -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
$change = @{status='doing'; position=0; ifUpdatedAt=$card.updatedAt} | ConvertTo-Json
Invoke-RestMethod -Method Patch -Uri "$api/tickets/$($card.id)" -Headers $headers -ContentType 'application/json' -Body $change
```

### Пример для локального агента на Python

```python
import json, os, urllib.request

def stub(method, path="", **fields):
    request = urllib.request.Request(
        os.environ["STUB_API_URL"] + path, method=method,
        headers={"Authorization": "Bearer " + os.environ["STUB_API_TOKEN"],
                 "Content-Type": "application/json"},
        data=json.dumps(fields).encode() if fields else None)
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response)

print(stub("GET")["project"])
task = stub("POST", "/tickets", title="Проверить авторизацию")
print(stub("PATCH", "/tickets/" + task["id"], status="doing", position=0))
```

Ошибки возвращаются как `{"error":"..."}`. Код 400 означает ошибку полей, 401 — недействительный ключ, 403 — отказ в доступе, 404 — неизвестный путь или недоступный тикет, 409 — конфликт, 413 — размер больше 64 КиБ, 415 — неверный тип данных. При 429 подождите завершения текущего запроса доступа и ещё 10 секунд. Если связь оборвалась после создания, проверьте список перед повторным POST.
