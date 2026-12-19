# Autonomous Core

- Начни с context --task "…" и symbol module.fn --contract. Для повторного чтения context --delta --semantic. tokens --profile ранжирует файлы.
- autopilot "Добавь Accordion;…" --budget 3000, tasks, progress. При waiting бери progress --file example/App.wv, подай JSON {file,base,from,to} в resume --patch через stdin. При budget увеличивай лимит только в рамках задания. Одна очередь на сайт. rollback ID откатывает исходники до применения миграций.
- patch Counter text reset Обнулить или patch --base example/Counter.wv и JSON в patch. diagnose, verify --brief. Для UI design audit до и design diff после, design fix accent "#164e63".
- Go-проект. generate app читает app.wv. generate resource Product name:text price:money. generate admin Product ограничивает модель. Явно задавай права, users role alice admin. generate auth --passkeys требует HTTPS при регистрации ключа.
- ship только для разрешённой цели WV_SHIP_TARGET и проверенных образа и зависимостей. При сбое остановись, сохрани диагностику. Без автоматического перехода к deploy.
