# Obsidian Kanban Plugin

**The Kanban plugin is looking for new maintainers.** Interested? [Read more here.](https://github.com/mgmeyers/obsidian-kanban/blob/main/MAINTAINERS.md)

---

Create markdown-backed Kanban boards in [Obsidian](https://obsidian.md/)

- [Bugs, Issues, & Feature Requests](https://github.com/mgmeyers/obsidian-kanban/issues)
- [Development Roadmap](https://github.com/mgmeyers/obsidian-kanban/projects/1)

![Screen Shot 2021-09-16 at 12.58.22 PM.png](https://github.com/mgmeyers/obsidian-kanban/blob/main/docs/Assets/Screen%20Shot%202021-09-16%20at%2012.58.22%20PM.png)

![Screen Shot 2021-09-16 at 1.10.38 PM.png](https://github.com/mgmeyers/obsidian-kanban/blob/main/docs/Assets/Screen%20Shot%202021-09-16%20at%201.10.38%20PM.png)

## Documentation

Find the plugin documentation here: [Obsidian Kanban Plugin Documentation](https://publish.obsidian.md/kanban/)

## This project

`Kanban-obsidian-actually` is a private development fork of the Obsidian Kanban plugin.

### Main features and fixes

- Added **Archive completed cards** to an individual list's menu. It archives only completed cards from that list instead of the whole board.
- Reused the plugin's completion rules, including custom Tasks status symbols and lists configured to mark all cards complete.
- Preserved the existing archive-date settings when moving cards to the archive.
- Fixed note-folder selection in popout windows and added validation for the configured note-folder path.
- Added diagnostic logging for note-folder selection and completed the Russian locale coverage for the fork's UI.

### Development

```bash
npm install
npm run build
```
