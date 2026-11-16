import type { App } from "obsidian";

declare global {
  /**
   * Глобальный объект приложения, который Obsidian инжектит в рантайме.
   * Нужен только для типизации — в бандл ничего не добавляет.
   */
  const app: App;
}

export {};
