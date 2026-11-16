// English

const en = {
  // main.ts
  'Open as kanban board': 'Open as kanban board',
  'Create new board': 'Create new board',
  'Archive completed cards in active board': 'Archive completed cards in active board',
  'Error: current file is not a Kanban board': 'Error: current file is not a Kanban board',
  'Convert empty note to Kanban': 'Convert empty note to Kanban',
  'Error: cannot create Kanban, the current note is not empty':
    'Error: cannot create Kanban, the current note is not empty',
  'Error: unable to create Kanban board': 'Unable to create Kanban board',
  'Choose board structure': 'Choose board structure',
  'Search board structure': 'Search board structure',
  'Empty board': 'Empty board',
  'Board with standard lists': 'Board with standard lists: Inbox / In progress / Done',
  Inbox: 'Inbox',
  'In progress': 'In progress',
  'New kanban board': 'New kanban board',
  'Untitled Kanban': 'Untitled Kanban',
  'Toggle between Kanban and markdown mode': 'Toggle between Kanban and markdown mode',

  'View as board': 'View as board',
  'View as list': 'View as list',
  'View as table': 'View as table',
  'Board view': 'Board view',

  // Debug
  'Debug': 'Debug',
  'Debug logging': 'Debug logging',
  'When toggled, the plugin will print detailed diagnostic logs to the developer console (Ctrl+Shift+I). Useful for troubleshooting the Note folder dropdown and other Choices.js-related issues. Off by default.':
    'When toggled, the plugin will print detailed diagnostic logs to the developer console (Ctrl+Shift+I). Useful for troubleshooting the Note folder dropdown and other Choices.js-related issues. Off by default.',

  // KanbanView.tsx
  'Open as markdown': 'Open as markdown',
  'Open board settings': 'Open board settings',
  'Archive completed cards': 'Archive completed cards',
  // B6.6: undo/redo изменений доски
  'Undo board change': 'Undo board change',
  'Redo board change': 'Redo board change',
  'Nothing to undo': 'Nothing to undo',
  'Nothing to redo': 'Nothing to redo',
  'Undone: {{label}}': 'Undone: {{label}}',
  'Redone: {{label}}': 'Redone: {{label}}',
  'History was reset after an external change': 'Undo history was reset after an external change to the board',
  'Something went wrong': 'Something went wrong',
  'You may wish to open as markdown and inspect or edit the file.':
    'You may wish to open as markdown and inspect or edit the file.',
  'Are you sure you want to archive all completed cards on this board?':
    'Are you sure you want to archive all completed cards on this board?',

  // parser.ts
  Complete: 'Complete',
  Archive: 'Archive',
  'Invalid Kanban file: problems parsing frontmatter':
    'Invalid Kanban file: problems parsing frontmatter',
  "I don't know how to interpret this line:": "I don't know how to interpret this line:",
  Untitled: 'Untitled', // auto-created column

  // settingHelpers.ts
  'Note: No template plugins are currently enabled.':
    'Note: No template plugins are currently enabled.',
  default: 'default',
  'Search...': 'Search...',

  // Settings.ts
  'New line trigger': 'New line trigger',
  'Select whether Enter or Shift+Enter creates a new line. The opposite of what you choose will create and complete editing of cards and lists.':
    'Select whether Enter or Shift+Enter creates a new line. The opposite of what you choose will create and complete editing of cards and lists.',
  'Shift + Enter': 'Shift + Enter',
  Enter: 'Enter',
  'Prepend / append new cards': 'Prepend / append new cards',
  'This setting controls whether new cards are added to the beginning or end of the list.':
    'This setting controls whether new cards are added to the beginning or end of the list.',
  Prepend: 'Prepend',
  'Prepend (compact)': 'Prepend (compact)',
  Append: 'Append',
  'These settings will take precedence over the default Kanban board settings.':
    'These settings will take precedence over the default Kanban board settings.',
  'Set the default Kanban board settings. Settings can be overridden on a board-by-board basis.':
    'Set the default Kanban board settings. Settings can be overridden on a board-by-board basis.',
  'Note template': 'Note template',
  'This template will be used when creating new notes from Kanban cards.':
    'This template will be used when creating new notes from Kanban cards.',
  'No template': 'No template',
  'Note folder': 'Note folder',
  'Notes created from Kanban cards will be placed in this folder. If blank, they will be placed in the default location for this vault.':
    'Notes created from Kanban cards will be placed in this folder. If blank, they will be placed in the default location for this vault.',
  'Default folder': 'Default folder',
  'List width': 'List width',
  'Expand lists to full width in list view': 'Expand lists to full width in list view',
  'Enter a number to set the list width in pixels.':
    'Enter a number to set the list width in pixels.',
  'Maximum number of archived cards': 'Maximum number of archived cards',
  "Archived cards can be viewed in markdown mode. This setting will begin removing old cards once the limit is reached. Setting this value to -1 will allow a board's archive to grow infinitely.":
    "Archived cards can be viewed in markdown mode. This setting will begin removing old cards once the limit is reached. Setting this value to -1 will allow a board's archive to grow infinitely.",
  'Display card checkbox': 'Display card checkbox',
  'When toggled, a checkbox will be displayed with each card':
    'When toggled, a checkbox will be displayed with each card',
  'Reset to default': 'Reset to default',
  'Date & Time': 'Date & Time',
  'Date trigger': 'Date trigger',
  'When this is typed, it will trigger the date selector':
    'When this is typed, it will trigger the date selector',
  'Time trigger': 'Time trigger',
  'When this is typed, it will trigger the time selector':
    'When this is typed, it will trigger the time selector',
  'Date format': 'Date format',
  'This format will be used when saving dates in markdown.':
    'This format will be used when saving dates in markdown.',
  'For more syntax, refer to': 'For more syntax, refer to',
  'format reference': 'format reference',
  'Your current syntax looks like this': 'Your current syntax looks like this',
  'Time format': 'Time format',
  'Date display format': 'Date display format',
  'This format will be used when displaying dates in Kanban cards.':
    'This format will be used when displaying dates in Kanban cards.',
  'Show relative date': 'Show relative date',
  "When toggled, cards will display the distance between today and the card's date. eg. 'In 3 days', 'A month ago'. Relative dates will not be shown for dates from the Tasks and Dataview plugins.":
    "When toggled, cards will display the distance between today and the card's date. eg. 'In 3 days', 'A month ago'. Relative dates will not be shown for dates from the Tasks and Dataview plugins.",

  'Move dates to card footer': 'Move dates to card footer',
  "When toggled, dates will be displayed in the card's footer instead of the card's body.":
    "When toggled, dates will be displayed in the card's footer instead of the card's body.",
  'Move tags to card footer': 'Move tags to card footer',
  "When toggled, tags will be displayed in the card's footer instead of the card's body.":
    "When toggled, tags will be displayed in the card's footer instead of the card's body.",
  'Move task data to card footer': 'Move task data to card footer',
  "When toggled, task data (from the Tasks plugin) will be displayed in the card's footer instead of the card's body.":
    "When toggled, task data (from the Tasks plugin) will be displayed in the card's footer instead of the card's body.",
  'Inline metadata position': 'Inline metadata position',
  'Controls where the inline metadata (from the Dataview plugin) will be displayed.':
    'Controls where the inline metadata (from the Dataview plugin) will be displayed.',
  'Card body': 'Card body',
  'Card footer': 'Card footer',
  'Merge with linked page metadata': 'Merge with linked page metadata',

  'Hide card counts in list titles': 'Hide card counts in list titles',
  'When toggled, card counts are hidden from the list title':
    'When toggled, card counts are hidden from the list title',
  'Link dates to daily notes': 'Link dates to daily notes',
  'When toggled, dates will link to daily notes. Eg. [[2021-04-26]]':
    'When toggled, dates will link to daily notes. Eg. [[2021-04-26]]',
  'Add date and time to archived cards': 'Add date and time to archived cards',
  'When toggled, the current date and time will be added to the card title when it is archived. Eg. - [ ] 2021-05-14 10:00am My card title':
    'When toggled, the current date and time will be added to the card title when it is archived. Eg. - [ ] 2021-05-14 10:00am My card title',
  'Add archive date/time after card title': 'Add archive date/time after card title',
  'When toggled, the archived date/time will be added after the card title, e.g.- [ ] My card title 2021-05-14 10:00am. By default, it is inserted before the title.':
    'When toggled, the archived date/time will be added after the card title, e.g.- [ ] My card title 2021-05-14 10:00am. By default, it is inserted before the title.',
  'Archive date/time separator': 'Archive date/time separator',
  'This will be used to separate the archived date/time from the title':
    'This will be used to separate the archived date/time from the title',
  'Archive date/time format': 'Archive date/time format',
  'Kanban Plugin': 'Kanban Plugin',
  'Tag click action': 'Tag click action',
  'Search Kanban Board': 'Search Kanban Board',
  'Search Obsidian Vault': 'Search Obsidian Vault',
  'This setting controls whether clicking the tags displayed below the card title opens the Obsidian search or the Kanban board search.':
    'This setting controls whether clicking the tags displayed below the card title opens the Obsidian search or the Kanban board search.',
  'Tag colors': 'Tag colors',
  'Set colors for tags displayed in cards.': 'Set colors for tags displayed in cards.',
  'Linked Page Metadata': 'Linked Page Metadata',
  'Inline Metadata': 'Inline Metadata',
  'Display metadata for the first note linked within a card. Specify which metadata keys to display below. An optional label can be provided, and labels can be hidden altogether.':
    'Display metadata for the first note linked within a card. Specify which metadata keys to display below. An optional label can be provided, and labels can be hidden altogether.',
  'Board Header Buttons': 'Board Header Buttons',
  'Calendar: first day of week': 'Calendar: first day of week',
  'Override which day is used as the start of the week':
    'Override which day is used as the start of the week',
  Sunday: 'Sunday',
  Monday: 'Monday',
  Tuesday: 'Tuesday',
  Wednesday: 'Wednesday',
  Thursday: 'Thursday',
  Friday: 'Friday',
  Saturday: 'Saturday',
  'Background color': 'Background color',
  Tag: 'Tag',
  'Text color': 'Text color',
  'Date is': 'Date is',
  Today: 'Today',
  'After now': 'After now',
  'Before now': 'Before now',
  'Between now and': 'Between now and',
  'Display date colors': 'Display date colors',
  'Set colors for dates displayed in cards based on the rules below.':
    'Set colors for dates displayed in cards based on the rules below.',
  'Add date color': 'Add date color',

  // MetadataSettings.tsx
  'Metadata key': 'Metadata key',
  'Display label': 'Display label',
  'Hide label': 'Hide label',
  'Drag to rearrange': 'Drag to rearrange',
  Delete: 'Delete',
  'Add key': 'Add key',
  'Add tag': 'Add tag',
  'Field contains markdown': 'Field contains markdown',
  'Tag sort order': 'Tag sort order',
  'Set an explicit sort order for the specified tags.':
    'Set an explicit sort order for the specified tags.',

  // TagColorSettings.tsx
  'Add tag color': 'Add tag color',

  // components/Table.tsx
  List: 'List',
  Card: 'Card',
  Date: 'Date',
  Tags: 'Tags',

  Priority: 'Priority',
  Start: 'Start',
  Created: 'Created',
  Scheduled: 'Scheduled',
  Due: 'Due',
  Cancelled: 'Cancelled',
  Recurrence: 'Recurrence',
  'Depends on': 'Depends on',
  ID: 'ID',

  // components/Item/Item.tsx
  'More options': 'More options',
  Cancel: 'Cancel',
  Done: 'Done',
  Save: 'Save',

  // components/Item/ItemContent.tsx
  today: 'today',
  yesterday: 'yesterday',
  tomorrow: 'tomorrow',
  'Change date': 'Change date',
  'Change time': 'Change time',

  // components/Item/ItemForm.tsx
  'Card title...': 'Card title...',
  'Add card': 'Add card',
  'Add a card': 'Add a card',

  // components/Item/ItemMenu.ts
  'Edit card': 'Edit card',
  'New note from card': 'New note from card',
  'Archive card': 'Archive card',
  'Delete card': 'Delete card',
  'Edit date': 'Edit date',
  'Add date': 'Add date',
  'Remove date': 'Remove date',
  'Edit time': 'Edit time',
  'Add time': 'Add time',
  'Remove time': 'Remove time',
  'Duplicate card': 'Duplicate card',
  'Split card': 'Split card',
  'Copy link to card': 'Copy link to card',
  'Insert card before': 'Insert card before',
  'Insert card after': 'Insert card after',
  'Add label': 'Add label',
  'Move to top': 'Move to top',
  'Move to bottom': 'Move to bottom',
  'Move to list': 'Move to list',

  // components/Lane/LaneForm.tsx
  'Enter list title...': 'Enter list title...',
  'Mark cards in this list as complete': 'Mark cards in this list as complete',
  'Add list': 'Add list',
  'Add a list': 'Add a list',

  // components/Lane/LaneHeader.tsx
  'Move list': 'Move list',
  Close: 'Close',
  'Collapse list': 'Collapse list',
  'Expand list': 'Expand list',

  // components/Lane/LaneMenu.tsx
  'Are you sure you want to delete this list and all its cards?':
    'Are you sure you want to delete this list and all its cards?',
  'Yes, delete list': 'Yes, delete list',
  'Are you sure you want to archive this list and all its cards?':
    'Are you sure you want to archive this list and all its cards?',
  'Yes, archive list': 'Yes, archive list',
  'Are you sure you want to archive all cards in this list?':
    'Are you sure you want to archive all cards in this list?',
  'Yes, archive cards': 'Yes, archive cards',
  'Are you sure you want to archive all completed cards in this list?':
    'Are you sure you want to archive all completed cards in this list?',
  'Yes, archive completed cards': 'Yes, archive completed cards',
  'Edit list': 'Edit list',
  'Archive cards': 'Archive cards',
  'Archive list': 'Archive list',
  'Delete list': 'Delete list',
  'Insert list before': 'Insert list before',
  'Insert list after': 'Insert list after',
  'Sort by card text': 'Sort by card text',
  'Sort by done': 'Sort by done',
  'Completed at top': 'Completed at top',
  'Completed at bottom': 'Completed at bottom',
  'Sort by date': 'Sort by date',
  'Sort by tags': 'Sort by tags',
  'Sort by': 'Sort by',
  'Move completed cards to list': 'Move completed cards to list',

  // components/helpers/renderMarkdown.ts
  'Unable to find': 'Unable to find',
  'Open in default app': 'Open in default app',

  // helpers/linkCardToNote.ts
  'Link card to existing note': 'Link card to existing note',
  'Add dated entry to linked note': 'Add dated entry to linked note',
  'Choose a note': 'Choose a note',
  'Choose a section (optional)': 'Choose a section (optional)',
  'No section': 'No section',
  'This card is already linked to that note': 'This card is already linked to that note',
  'Adding a dated entry is already in progress': 'Adding a dated entry is already in progress',
  'This card has no linked note yet': 'This card has no linked note yet',
  'Linked note was not found or is not a regular note': 'Linked note was not found or is not a regular note',
  'Automatic insert is unsafe here: the file ends inside code or comment': 'Automatic insert is unsafe here: the file ends inside code or comment',

  // helpers/createNoteFromCard.ts
  'Creating a note from this card is already in progress':
    'Creating a note from this card is already in progress',
  'Template file not found': 'Template file not found',
  'This template uses Templater (<% %>), which is not supported here. Create the note manually and insert the template.':
    'This template uses Templater (<% %>), which is not supported here. Create the note manually and insert the template.',
  'Could not find a free file name in the target folder':
    'Could not find a free file name in the target folder',
  'The card could not be linked automatically. The note was created: ':
    'The card could not be linked automatically. The note was created: ',

  // components/Kanban.tsx (B6.4: сохранённые фильтры)
  'Card filters': 'Card filters',
  'Card filter': 'Card filter',
  'All cards': 'All cards',
  Overdue: 'Overdue',
  Status: 'Status',
  'Filter by tag': 'Filter by tag',
  'Choose tag': 'Choose tag',
  'Filter by status': 'Filter by status',
  Open: 'Open',
  'Clear filter': 'Clear filter',

  // components/Editor/MarkdownEditor.tsx
  Submit: 'Submit',

  // B6.3: board structure presets
  'Board structure presets': 'Board structure presets',
  'One preset per line: Name = Lane 1 | Lane 2. Presets are used only for new boards and never change cards of existing boards.': 'One preset per line: Name = Lane 1 | Lane 2. Presets are used only for new boards and never change cards of existing boards.',
  'Presets': 'Presets',
  'Example: Work = Backlog | In progress | Done': 'Example: Work = Backlog | In progress | Done',
  'Folder for new boards': 'Folder for new boards',
  'New boards created from a preset are placed here. Empty means the default location.': 'New boards created from a preset are placed here. Empty means the default location.',
  'Context template': 'Context template',
  'Short text inserted at the top of new boards created from a preset.': 'Short text inserted at the top of new boards created from a preset.',
  'Preset for new boards': 'Preset for new boards',
  'Preset applied by the new board command. Ask means always show the picker.': 'Preset applied by the new board command. Ask means always show the picker.',
  'Ask': 'Ask',
  'Lanes': 'Lanes',
  'Save board structure as preset': 'Save board structure as preset',
  'Preset name': 'Preset name',
  'This board has no lanes to save': 'This board has no lanes to save',
  'Please enter a preset name': 'Please enter a preset name',
  'Board structure preset saved': 'Board structure preset saved',


  // B6.7: settings search
  'Search settings': 'Search settings',
  'Filter settings by name. Hidden settings are not reset.': 'Filter settings by name. Hidden settings are not reset.',
  'Scope': 'Scope',
  'All': 'All',
  'Local': 'Local',
  'Global': 'Global',
  'Only WIP settings': 'Only WIP settings',
  'Only completed settings': 'Only completed settings',
  'Shown matches': 'Shown matches',
  'Shown all settings': 'Shown all settings',
};

export type Lang = typeof en;
export default en;
