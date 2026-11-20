/**
 * Тонкий загрузчик: `npm test` запускает `tests/**\/*.test.mjs`, а TypeScript-тест
 * W2 потока C лежит в `tests/w2-view.test.ts`. Node 24 исполняет `.ts` напрямую
 * (type stripping), поэтому загрузчик только импортирует тест — все проверки
 * регистрируются в общем раннере.
 */
import './w2-view.test.ts';
import './w2-render-behavior.mjs';
