# Iskra X Web SDK для локального архива

Отдельный вход `activateOfflineWorkspace()` загружает общее ядро Iskra X в WASM и открывает собственную базу IndexedDB. Обычная сборка и интерфейс Iskra Web продолжают использовать текущий вход приложения.

Перед `acceptLedger` хост получает и подтверждает отпечаток первого Root по независимому каналу. WASM проверяет подписи и продолжение ранее принятого реестра. Две вкладки могут предложить разные продолжения, но атомарная проверка версии в IndexedDB сохраняет одно из них. База хранит зашифрованный checkpoint. Ключ AES-GCM помечен как неизвлекаемый, а привязка шифротекста включает идентификатор аккаунта и версию записи.

`withArchive` принимает выбранные локальные файлы и ввод пользователя. WASM открывает Recovery Kit для подтверждённого Root и выдаёт временный обработчик чтения. `readSegment` проверяет SHA-256 по доверенным метаданным и аутентифицирует шифротекст. Обработчик действует на время вызова. Хост отвечает за время жизни полученного открытого текста.

JavaScript на том же origin может вызывать операции с ключом, а расширения браузера могут читать открытую страницу. Поэтому отдельный origin, строгая CSP и контроль поставки кода входят в условия выпуска. Проверка отката действует относительно сохранённого checkpoint. После очистки хранилища или восстановления профиля браузера требуется вновь подтвердить Root и проверить актуальность head доверенным источником. Для отправки сообщений, активации устройств, сетевого восстановления и поиска Vault требуется отдельная интеграция.

## Локальная сборка и проверка

Нужны соседний checkout `../iskra`, установленный таргет `wasm32-unknown-unknown`, `wasm-bindgen` CLI 0.2.130 и зависимости Iskra Web. Команды создают артефакт в отдельном временном каталоге.

```sh
cargo build --manifest-path ../iskra/IskraX/Cargo.toml -p iskra-x-core \
  --target wasm32-unknown-unknown --release --locked --offline
cargo build --manifest-path ../iskra/IskraX/Cargo.toml -p iskra-x-core \
  --example web_archive_fixture --locked --offline
work=$(mktemp -d)
wasm=../iskra/IskraX/target/wasm32-unknown-unknown/release/iskra_x_core.wasm
storage=../iskra/IskraX/bindings/wasm/account-storage.mjs
../iskra/IskraX/target/debug/examples/web_archive_fixture > "$work/fixture.json"
node scripts/build-iskra-x-offline.mjs "$(command -v wasm-bindgen)" "$wasm" "$storage" "$work/web"
wasm-bindgen --target nodejs --out-dir "$work/node" "$wasm"
node scripts/test-iskra-x-archive.mjs "$work/node/iskra_x_core.js" "$storage" "$work/fixture.json"
node scripts/test-iskra-x-browser.mjs "$work/web" "$work/fixture.json"
```

Первый тест использует собранный WASM, WebCrypto и `fake-indexeddb`. Второй использует настоящий IndexedDB в Chromium под строгой CSP и перехватывает все запросы. Для уже установленной версии Chromium можно задать `PW_CHROMIUM_PATH`. Синтетическая запись в обоих тестах создаётся нативным ядром Rust.
