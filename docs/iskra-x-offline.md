# Iskra X Web SDK для локального архива

Отдельный вход `activateOfflineWorkspace()` загружает общее ядро Iskra X в WASM и открывает собственную базу IndexedDB. Обычная сборка и интерфейс Iskra Web продолжают использовать текущий вход приложения.

Перед `acceptLedger` хост получает и подтверждает отпечаток первого Root по независимому каналу. WASM проверяет подписи и продолжение ранее принятого реестра. Две вкладки могут предложить разные продолжения, но атомарная проверка версии в IndexedDB сохраняет одно из них. База хранит зашифрованный checkpoint. Ключ AES-GCM помечен как неизвлекаемый, а привязка шифротекста включает идентификатор аккаунта и версию записи.

`withArchive` принимает выбранные локальные файлы и ввод пользователя. WASM открывает Recovery Kit для подтверждённого Root и выдаёт временный обработчик чтения. `readSegment` проверяет SHA-256 по доверенным метаданным и аутентифицирует шифротекст. Обработчик действует на время вызова. Хост отвечает за время жизни полученного открытого текста.

Модель угроз описывает ограничения браузерного хранилища, независимое подтверждение ключей и критерий включения активного устройства. [Модель угроз Iskra X Web](iskra-x-threat-model.md).

## Проверка актуальности реестра

После `acceptLedger` хост отдельно сверяет ключ независимого свидетеля и передаёт `enrollWitness` его публичный ключ и подтверждённый отпечаток. Отпечаток использует ту же метку, что и ключ свидетеля в карточке нативного контакта. В одной зашифрованной записи сохраняются ключ свидетеля и принятый checkpoint. После привязки продвижение записи проходит через `verifyCurrentWitness`.

Хост явно передаёт функцию доставки запроса к выбранному свидетелю. WASM создаёт одноразовый nonce и проверяет подпись ответа, принадлежность к этому Root, точное соответствие вершине проверенного реестра и продолжение принятой ветки. Запрос истекает через 30 секунд. Переход на другую страницу завершает проверку. Если другая вкладка успела обновить запись, проверку повторяют с новой базовой версией. Успешный результат сохраняет вершину для последующих проверок.

## Локальная сборка и проверка

Нужны соседний checkout `../iskra`, установленный таргет `wasm32-unknown-unknown`, `wasm-bindgen` CLI 0.2.130 и зависимости Iskra Web. Команды создают артефакт в отдельном временном каталоге.

```sh
cargo build --manifest-path ../iskra/IskraX/Cargo.toml -p iskra-x-core \
  --target wasm32-unknown-unknown --release --locked --offline
cargo build --manifest-path ../iskra/IskraX/Cargo.toml -p iskra-x-core \
  --example web_archive_fixture --locked --offline
cargo build --manifest-path ../iskra/IskraX/Cargo.toml -p iskra-x-sdk \
  --example web_witness_fixture --locked --offline
work=$(mktemp -d)
wasm=../iskra/IskraX/target/wasm32-unknown-unknown/release/iskra_x_core.wasm
storage=../iskra/IskraX/bindings/wasm/account-storage.mjs
../iskra/IskraX/target/debug/examples/web_archive_fixture > "$work/fixture.json"
node scripts/build-iskra-x-offline.mjs "$(command -v wasm-bindgen)" "$wasm" "$storage" "$work/web"
wasm-bindgen --target nodejs --out-dir "$work/node" "$wasm"
node scripts/test-iskra-x-archive.mjs "$work/node/iskra_x_core.js" "$storage" "$work/fixture.json"
witness=../iskra/IskraX/target/debug/examples/web_witness_fixture
node scripts/test-iskra-x-witness.mjs "$work/node/iskra_x_core.js" "$storage" "$witness"
node scripts/test-iskra-x-browser.mjs "$work/web" "$work/fixture.json" "$witness"
```

Прогоны Node используют собранный WASM, WebCrypto и `fake-indexeddb`. Chromium использует настоящий IndexedDB и строгую CSP. Браузерный сценарий перехватывает запросы и передаёт запрос свидетелю на локальный процесс Rust через stdin. Ответ подписывает независимый тестовый ключ, который хранится в SQLCipher. Для уже установленной версии Chromium можно задать `PW_CHROMIUM_PATH`.

## Стенд одноразового предложения привязки

`pairing-lab.mjs` собирается отдельно с `web-pairing-lab` и `--pairing-lab`. Вход требует верхнеуровневый loopback origin без управляющего service worker и Root, ранее закреплённый в архивной рабочей области. WASM создаёт нативный `WaitingDevice` и новый MLS KeyPackage. Обёртка связывает его шифротекст с Root, идентификатором сессии, версией и сроком предложения. Зашифрованная запись находится в отдельной IndexedDB. Неизвлекаемый ключ WebCrypto шифрует одновременно шифротекст WASM и случайный 256-битный ключ его обёртки.

После перезапуска `pending` возвращает только идентификатор и время истечения. `claim` проверяет нативное предложение и атомарно заменяет ровно прочитанную версию отметкой расходования. Публичное подписанное предложение становится доступно после записи отметки. `cancel` также записывает отметку и убирает ключ и шифротекст из текущей записи. Вкладка, проигравшая гонку версии, не получает предложение. Оптический код и активация устройства в стенд не входят.

Чтобы воспроизвести тест, при сборке WASM выше добавьте `--features web-pairing-lab`. Затем используйте отдельный выходной каталог и запустите Chromium-сценарий с тем же синтетическим архивом.

```sh
node scripts/build-iskra-x-offline.mjs "$(command -v wasm-bindgen)" "$wasm" "$storage" "$work/pairing" --pairing-lab
node scripts/test-iskra-x-pairing-lab.mjs "$work/pairing" "$work/fixture.json"
```
