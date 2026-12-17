### Формы и API

Опиши `path`, `input` и `output` в `forms.json`. Образец — `Preview.wv`. Используй `useForm project`, `form bind={project}`, `input bind={project.title}`. Свяжи label с полем, покажи ошибку рядом и блокируй повторную отправку через `disabled={project.pending}`.

Схемы принимают плоские объекты с обязательными полями string, number и boolean. Клиент работает с JSON на том же origin по путям `/api/...`, без cookies и редиректов. Встроенный `/api/preview` работает только на локальном демосервере. Для нового API проверь наличие серверного обработчика и независимой серверной валидации.
