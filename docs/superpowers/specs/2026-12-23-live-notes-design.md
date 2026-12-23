# Notes edited in place, and a livelier graph

Todo cards #50 and #51. The note column should read like Notion: always rendered, typed into where
it stands. The graph should show the links the notes really have and feel alive. No new dependency.

## Notes

- **The text is the truth.** `openNote.text` is the whole note, updated on every keystroke; a note
  is dirty when it differs from `base`, what the disk held. Nothing lives only in a text field.
- `noteBlocks(text)` splits a note into blocks (heading, paragraph, list item, quote line, fenced
  code, table, rule, blank run). Their `raw` strings joined are the note, byte for byte.
- Clicking a block swaps its content for a textarea in the block's own font. The marker (`## `,
  `- `, `1. `, `> `, `- [ ] `) stays drawn, not typed; Backspace at the start removes it, typing one
  brings it back. Code and tables show their source.
- Writing back goes line by line (`rewriteLines`): lines whose text did not change keep their bytes,
  new ones take the note's line ending.
- A new paragraph is a draft: it reaches the text, with the blank lines it needs, once something is
  typed.
- Keys: Up/Down and Left/Right cross blocks, Enter continues a list or starts a paragraph,
  Shift+Enter breaks the line, Tab/Shift+Tab indent an item, Ctrl+Z/Ctrl+Y, Ctrl+S, Esc leaves and
  Enter comes back.
- Unsaved text also goes to `localStorage`, so closing the window or a crash does not lose it.
- Links (`[[note]]`, `[name](file.md)`, web) open on click. Everything is escaped before any rule.

## Graph

- `linkedNotes` resolves wikilinks and relative `.md` links, code left out. The graph and "Linked
  from" both use it.
- `stepGraph` is one cooling step of the layout. The window runs one per frame when the graph opens
  or a node is dragged, and stops asking for frames when it has cooled and no fade is running. With
  reduced motion the layout is computed at once.
- Colour by top folder from the theme's terminal colours, with a legend; size by number of links;
  hovering a note keeps its neighbours and fades the rest; `placeLabels` drops labels that would
  overlap, best linked notes first.

## Approaches considered

- `contenteditable` over the rendered HTML: closest to Notion, but the markdown would have to be
  rebuilt from the DOM, which rewrites lines nobody touched.
- An editor library (CodeMirror, ProseMirror): a dependency, ruled out by the task.
- One textarea per block over the source: chosen. Selecting text across blocks works for copying,
  not for editing.
