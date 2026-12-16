# Bad vs. good tool design: `save` vs `create_note`

The deliberately bad tool is in `create-note-bad.ts`. It is not imported by `src/index.ts`, so it is not registered on the live server. The server still exposes only `list_notes`, `get_note`, `create_note`, and `delete_note`.

| Design area | Bad `save` | Good `create_note` |
| --- | --- | --- |
| Name | `save` is vague and could mean save a file, setting, draft, or note. | `create_note` names the action and the resource. |
| Description | Missing, so the model gets no purpose, return, or boundary information. | Explains that it persists a note in KV and returns the generated ID and metadata. |
| Input schema | One optional `data: any`, so the model can send anything or nothing. | Requires a bounded `title` and `body`, and limits `tags` to a known enum and five items. |
| Disambiguation | Competes with every other save-shaped action. | Clearly distinct from `list_notes`, `get_note`, and `delete_note`. |
| Validation | Mistakes reach the handler and can only produce a generic result. | Invalid calls are rejected before the handler with specific schema errors. |
| Output | Bare `"Saved"` with no identifier for follow-up calls. | Returns the new note, including the ID needed by `get_note` and `delete_note`. |
| Annotations | None. | Has a title and accurate read/write/destructive hints. |

The good version is called correctly more often because its name and description give the model a clear selection signal, while its schema turns the intended arguments into an obvious, bounded shape. The bad version forces the model to guess what `data` means and when `save` applies, so it is more likely to choose the wrong tool, omit required information, or send an unhelpful payload. Clear output and annotations also make the next tool call and the host's approval behavior predictable.
