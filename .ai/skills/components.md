### Компоненты и состояние

Один компонент — один файл с заглавной буквы. Два пробела задают вложенность, точка добавляет CSS-класс, ` | ` отделяет текст. Строка с текстом не принимает дочерние элементы.

```wv
props title
state count = 0
computed total = count * 2

section.card
  h2 | {title}
  button @click={count++} | Добавить
  output | {total}
```

Если это `CounterCard.wv`, подключи его как `CounterCard title="Счётчик"`. Для общего состояния объяви объект в `stores.json` и подключи через `store cart`. После перезагрузки страницы данные сбрасываются.

### Списки и маршруты

```wv
props items

if items.length
  ul
    for item of items key item.id
      li | {item.name}
else
  p | Пока пусто
```

Ключи должны быть уникальны и стабильны при сортировке. В `App.wv` свяжи `a href="#/catalog" | Каталог` с `route /catalog Catalog`. Оставь один резервный маршрут `route * Missing`. Проверь прямой переход и возврат назад.
