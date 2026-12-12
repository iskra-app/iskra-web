/**
 * Лица: существо-blobatar или инициалы.
 *
 * blobatar — оригинальный пакет (MIT), а не перевод Swift-порта обратно в JS: так
 * совпадение с нативной Искрой и с остальным миром гарантировано конструкцией. Тест
 * держит его на том же golden-файле, что `BlobatarTests` нативной Искры.
 *
 * Сид — идентификатор (Matrix ID или ID комнаты), никогда не имя: имя меняют, а лицо,
 * которое меняется, когда человек правит профиль, — не лицо. И никогда не
 * `blobatar.dev/avatar/<seed>`: это список всех собеседников, отправленный третьей стороне.
 */
import { blobatar } from 'blobatar';

const cache = new Map<string, string>();
const CACHE_LIMIT = 512;

/**
 * Существо для `<img src>`: data-URI (CSP разрешает `img-src data:`), уже увеличенное —
 * через `viewBox`, из центра. SVG в `<img>` — изолированный документ: ни скрипта, ни
 * запроса наружу, ни прохода через Trusted Types.
 */
export function creatureUri(seed: string, dark = false): string {
  const key = (dark ? "dark:" : "light:") + seed;
  const hit = cache.get(key);
  if (hit) return hit;
  const markup = blobatar(seed);
  // The pinned generator emits the body and eyes as two fill groups.
  const groups = /<g fill="(#[0-9a-f]{6})">(.+?)<\/g><g fill="#[0-9a-f]{6}">(.+?)<\/g>/.exec(markup);
  if (!groups) throw new Error('Unexpected blobatar groups');
  const [, color, body, eyes] = groups;
  const weight = dark ? 0.31 : 0.24;
  const base = dark ? 0 : 255;
  const channels = color!.slice(1).match(/../g)!;
  const plate = channels.map(hex => Math.round(parseInt(hex, 16) * weight + base * (1 - weight)));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <defs>
      <clipPath id="circle"><circle cx="50" cy="50" r="50"/></clipPath>
      <mask id="face" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
        <rect width="100" height="100" fill="white"/><g fill="black">${eyes}</g>
      </mask>
    </defs>
    <g clip-path="url(#circle)">
      <circle fill="rgb(${plate.join(' ')})" cx="50" cy="50" r="50"/>
      <g transform="translate(-5 -5) scale(1.1)" fill="${color}" mask="url(#face)">${body}</g>
    </g>
  </svg>`;
  const uri = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  cache.set(key, uri);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return uri;
}

/**
 * Инициалы — как в нативной Искре: первые буквы двух слов, начинающихся с буквы или цифры.
 * «Тарас (работа)» — «ТР», а не «Т(»: скобка крупным кеглем читается как ошибка.
 */
export function initialsOf(name: string): string {
  const words = name
    .split(/\s+/)
    .filter((word) => /^[\p{L}\p{N}]/u.test(word))
    .slice(0, 2);
  const letters = words.map((word) => [...word][0]!).join('').toLocaleUpperCase();
  if (letters) return letters;
  const first = [...name.trim()][0];
  return first ? first.toLocaleUpperCase() : '';
}
