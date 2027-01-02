# Command Central

Command Central is a local web server with a browser dashboard, a Windows Electron app and an optional Claude Desktop panel. Claude and Codex agents can organize families through the same server. The server owns all family membership: each chat belongs to at most one family. Claude and Codex chats use their Desktop apps. Chats created here run in Claude Code, Codex Desktop or the configured Gemini CLI.

The desktop [Beställningar workspace](docs/order-register.md) tracks requested outcomes, owners, dated delivery evidence and reminders independently of chat activity. It includes incremental conversation classification, manual corrections and machine-readable inventory import.

## Setup

Run the dashboard server and provider-store integration tests on Windows. Install Node 24 or newer and npm. This package includes its chat readers, SQLite readers, status rules, deep links and TypeScript loader. Run the following commands from the directory containing `package.json`.

1. From this tool directory, restore its dependencies:

   ```powershell
   npm ci
   ```

2. Copy `config.example.json` to a private location and replace every `C:/Example/...` path with an absolute path on the machine. `codexHome` is the Codex user directory, `claudeSessionRoots` lists the Claude Desktop Code session directories, and `claudeTranscriptRoot` is the Claude CLI `projects` directory. Set `dataDir` to the directory for dashboard state. Select an existing collection directory, or deliberately create an empty directory for a new collection. Keep runtime data in a separate private directory. A missing data directory stops startup and is never recreated automatically. Set `orderRegisterDir` to the existing folder for the order register; it is required, a missing folder stops startup, and it can later be changed under **Inställningar** (see [docs/order-register.md](docs/order-register.md)). Start the web server from this tool directory in PowerShell:

   ```powershell
   npm run web -- --config C:/Example/command-central.local.json
   ```

3. Open the URL printed by the process, normally `http://127.0.0.1:43123`. Keep that process running while using either interface; Ctrl+C stops it. Add `--port <number>` to choose another port, or `--port 0` to allocate an available one. The server listens only on this computer's loopback interface; [Phone access](#phone-access) adds a second loopback listener for a relay. It does not configure automatic startup.

The web dashboard refreshes every 30 seconds while the page is visible. **Uppdatera** requests an immediate refresh and clears the result of the last action, which otherwise stays until the next action. Only the line about a sent message goes at the next refresh, since the delivery receipts keep its results. The server reads the list between its other actions. While one of them takes long, such as another client's send, a page that has waited 30 seconds says that the computer answers but may be busy, and tries again. After building once with `npm run build:web`, start without rebuilding with `node scripts/web.mjs --config <private-config-file>`.

The optional messaging integration needs an installed and trusted Agent Channel Bridge in the receiving apps. Configure `bridgeRoot` and `auditScript` to enable sending. Creating Claude chats needs Claude Code and creating Codex chats needs the Desktop app, each with its launcher skill under `skillsRoot`; Gemini needs its authenticated CLI. Browsing and organizing chats use the server directly. The bridge, outgoing-message checker and Desktop launchers are separate installations; configure their optional paths only when compatible implementations are installed. The example configuration enables source browsing and organization. Gemini discovery is disabled in the example; set `geminiHomes` to the intended `.gemini` directories to enable it.

## Local thread usage

The desktop and local web dashboard show estimated totals below each matching conversation. Open the conversation and expand the total to separate the thread's own usage from individual subagents. Credits and standard API-equivalent USD cover the recorded lifetime. The weekly percentage estimates the fraction of a full provider allowance consumed in the active seven-day window. It uses the account reading at the displayed time and the thread's share of local credit weights (Codex) or tokens (Claude). Remote activity and missing sessions can affect this estimate. A dash means unavailable. A reserve price marks a model without its own credit rate.

To connect a local collector, set `CODEX_USAGE_OUTPUT` or `CLAUDE_USAGE_OUTPUT` to an absolute directory before starting the server. Each collector writes a separate `thread-usage.json` there. No provider credentials are needed by the dashboard. The report is optional. Only metrics for matching chats and their descendants enter the local browser snapshot. The phone relay and CLI do not receive the report.

Example input with synthetic values and Unix timestamps in seconds:

```json
{
  "version": 1,
  "provider": "codex",
  "asOf": 1900000100,
  "window": { "reset": 1900400000, "observed": 1900000000, "used": 25 },
  "threads": [
    {
      "id": "example",
      "parent": null,
      "tokens": 1200,
      "credits": 1,
      "usd": 0.03,
      "weight": 1
    },
    {
      "id": "worker",
      "parent": "example",
      "tokens": 600,
      "credits": 0.5,
      "usd": 0.02,
      "weight": 0.5
    }
  ]
}
```

Use one row per native session ID, excluding descendants. For Claude Desktop use the underlying CLI session ID. Supply exclusive weights for **all** local threads from the reset minus seven days through the observation, including threads outside the displayed list. Use `null` for unknown USD, weight or window, omit credits for Claude and set `fallback` to true for a reserve price. The server stops displaying percentages when the window expires. Keep reports outside the repository and replace them atomically.

## Configuration and data

Machine paths, source directories and integration locations are supplied through the private JSON selected with `--config`. The agent CLI also accepts `COMMAND_CENTRAL_CONFIG` as the configuration file path. `config.example.json` uses invented paths; set the values for the host running the server.

Add `"semanticSearch": {}` to enable semantic message search (see [Semantic search](#semantic-search)). Its optional `indexDir` names another machine-local folder and `threads` sets the indexing worker's thread count (default 2). The configuration is rejected when `indexDir` lies inside `dataDir`.

Keep the configuration file and `dataDir` in separate private directories. Provider authentication stays with the installed provider applications; the Windows ADO adapter stores credentials in Windows Credential Manager. Environment files and files named `*.local.json` are excluded from the source files.

## Optional Claude Desktop plugin

The plugin requires the web server above to be running with the same private configuration.

1. Install the local marketplace and plugin only after the operator approves the changes to Claude's user settings. The marketplace is this tool directory; its name is `command-central-local`, and its plugin is `command-central`.
2. Set the plugin's three options: `repoRoot` to the directory containing this README, `configFile` to the private JSON, and `node` to the Node executable. All paths are configurable.
3. In an existing Claude Desktop Code conversation, let any current response finish, then run `/reload-plugins` and `/command-central` as separate commands. The reload reads the installed plugin and its options into that conversation. A new conversation can run `/command-central` directly. The panel reads when opened and refreshes every 30 seconds while open. Closing it prevents subsequent source refreshes.

The plugin can also be tested in an isolated CLI invocation with `--plugin-dir <absolute-mod-path>`. That option does not install it into Desktop.

An already open dashboard keeps its loaded JavaScript across server restarts. It compares the build identifier in its loaded HTML with `/api/health` during normal refreshes and shows an update notice when they differ. Save unsent drafts and use **Ctrl+R** to load the new dashboard. The notice never reloads the page or discards drafts automatically. This detection is available after a client has loaded a version containing it.

## Using groups and messages

Enter in **Gruppnamn** creates a family when no existing family is selected, or saves the selected family's name. **Sök** filters titles, projects and chat ids as text is entered. Message content is excluded by default so background message hits cannot replace a narrow name search. Enable **Sök även i meddelanden** to include indexed user and assistant messages (the choice is remembered in the dashboard settings, and by a phone for itself) across Claude, Codex and Gemini after a 180 ms typing pause, including older pages of nonarchived chats. Title hits stay ahead of other metadata hits, followed by message-only hits; existing order is preserved within each class. Turning message search off cancels pending reads and removes their results. Every query word must occur in the selected search scope; matching is literal, case insensitive and supports substrings. Result excerpts show the matching content. The selected family stays available as a move destination, and project, provider, status and tag filters still apply. Clicking **Alla konversationer** clears the search and shows the latest chats again. Enter refreshes source data; it is never needed to run a search.

The first snapshot starts a background search index, with progress and unreadable-chat counts displayed below the filters during search. The rebuildable `search.sqlite` in `dataDir` contains normalized message text and is private collection data. Subsequent refreshes index changed chats; failed reads retain the previous indexed content. Indexing walks the same normalized message pages as **Läs**, with the same per-message display length limit, leaving tool output and injected context out. Searching never starts a provider turn. Search results use the usual **Läs**, **Öppna** and drag-to-family actions; a reply is sent only through **Skicka svar**.

### Semantic search

With `semanticSearch` configured, message search is hybrid. The literal hits above are ranked by BM25 and fused by Reciprocal Rank Fusion with up to 20 chats whose content is closest in meaning to the query. A chat qualifies only when its best similarity lies at least one standard deviation above the mean for that query, so a query with no real semantic neighbours adds nothing. A Swedish question can thereby find an English answer or a code block. A chat found only by meaning shows its excerpt after **Liknande innehåll**. Title and metadata hits come first, and every group keeps the list's newest-first order: the fused rank decides which chats are shown, not where they appear. The search status shows semantic coverage beside the literal status, and index progress never keeps the dashboard polling. The embedding worker runs below normal priority, so on a busy machine its cold start can take minutes. A search response therefore waits at most one second for semantic hits; until they are ready it returns the literal hits with `semantic.querying`, and the dashboard asks again each second and fuses the semantic hits when they arrive. Repeated requests for the same query share one computation. Queries shorter than three characters, a missing model or an unavailable index leave literal search unchanged. Every consumer of the `search` action (dashboard, phone and agent CLI) receives the same fused result.

The model is [IBM Granite Embedding 97M multilingual R2](https://huggingface.co/ibm-granite/granite-embedding-97m-multilingual-r2) (Apache 2.0, trained on Swedish and on code retrieval), pinned to one revision and run as int8 ONNX on the CPU. It downloads about 100 MB on first use. Messages are packed into chunks of about 1,200 characters, and each chunk is stored as 384 int8 values with one scale. Similarity is a linear scan over the vectors held in server memory, about 400 bytes per chunk.

Vectors and the model are machine-local derived data: `%LOCALAPPDATA%\CommandCentral` on Windows, `$XDG_CACHE_HOME/command-central` or `~/.cache/command-central` elsewhere, with one `semantic/index-<id>.sqlite` per data directory. They never enter `dataDir`, which may be synchronized between machines; each machine rebuilds its own index from its own conversation stores. Deleting the folder only causes a rebuild.

The index is built for continuous operation on a busy machine:

- A chat is embedded only after 3 minutes without activity, so a working conversation costs one update when it settles, not one per refresh. Newest chats are embedded first.
- Only new chunks are embedded. Packing is greedy from the oldest message, so an appended reply changes the last chunk or two; unchanged rows stay as they are, and removed chunks are deleted.
- Indexing and queries share one Node worker with one model instance (about 400–600 MB while it runs, mostly the tokenizer vocabulary) and 2 ONNX threads. It runs at the lowest scheduling priority (the idle class on Windows), so it only receives CPU time that other work leaves unused, and handles one request at a time. Without dashboard refreshes nothing is indexed.
- A query is served before queued indexing batches. A running batch of 2 chunks finishes first, and the worker is raised to below-normal priority while a query waits. The worker exits 3 minutes after its last request; the next search or indexing pass starts it again in a few seconds. Repeated or polled queries reuse a cached vector. The server itself never loads the model and holds only the vectors.
- A failed model load or worker exit ends the indexing pass instead of retrying for each chat; the next refresh tries again.

**Status** in the filter row opens a list with a checkbox for each status a chat can show: Arbetar, Väntar på dig, Gränsstopp, Oläst, Inaktiv, Äldre and Okänd. **Gränsstopp** marks a Claude chat whose latest turn the account's usage limit stopped; the row shows when the limit resets, or that it has reset, and the status lasts until the chat is retried. Clearing a box hides that status's chats; **Markera alla** and **Avmarkera alla** inside the list check or clear every box. The control reads **Alla statusar** when nothing is hidden and, for example, **Status (2 av 7)** otherwise. The status filter combines with search, project, source, family and tag filters and with the result count and paging. With every status cleared the list is empty and says so. The choice is kept per browser, like the folded panels. Escape or a click outside closes the list.

Click the selected family again to deselect it and clear the name editor before creating another family. **Markera alla** selects every chat matching the active filters, across pages; **Avmarkera alla** clears the selection for that view. Exact selections are saved on the server for each family or combined-family view and restored when revisiting, including explicitly empty selections. Remembered family selections are bounded to current membership; moved or missing chats cannot remain as hidden recipients or bulk-action targets. Global search has its own selection, so clearing the search restores the family's selection. A chat row shows its saved family or **Utan familj**.

Family sorting is saved on the server. Choose **Bokstavsordning** or **Senaste aktivitet** and use the direction arrow to reverse it, or choose **Manuell ordning**. Activity means the latest activity among a family's member chats. The star inside each card pins or unpins that family; pinned families stay above unpinned ones in every mode. Drag a family to arrange it among other families with the same pinned state. The list animates its preview while dragging; dropping saves the order and switches to manual mode. Cancelling restores the original order. Reordering changes layout without changing chat membership.

Drag the dividers between panels to change their widths. A focused divider also accepts Left/Right keys. **Radbryt rubriker**, directly below sorting in the family menu, toggles wrapping of family and chat titles. Panel widths and wrapping are stored on the server alongside the family preferences and are restored by browser and Electron clients; a phone keeps its own choice of wrapping. Narrow windows stack the message panel below the conversation list. On a phone's screen, upright or on its side, each chat in the list is a card with its whole title, status, last activity and **Läs**, and a tap on the title opens the reading view. The family and tag panels fold away with the chevron in their headers, the **Familjer** and **Taggar** buttons at the top, or Ctrl+B and Ctrl+Shift+B; an edge tab brings a folded panel back. The folded state is kept per browser. In the Electron app, Ctrl+Plus, Ctrl+Minus and Ctrl+0 zoom in, out and reset (50–200 %); the zoom level is kept per computer.

Families are stored by the server in `families.json`. On the first request, existing personal groups and native relationship families are imported once. Existing personal membership takes priority if it overlaps a discovered family. The legacy `groups.json` remains intact. Subsequent reads use the saved partition, so manual moves, removals, merges and deletions survive source refresh and server restart. Newly discovered chats remain unassigned until organized. Source parent/child metadata is used for the initial import; titles and shared folders do not imply a relationship.

To create a family, mark chats, enter a name and choose **Skapa av markerade**. This moves the chats from their previous families. To add chats, select the destination family and search. Each result offers **Lägg till**, which names the family on hover and to screen readers, and the bar above the results can add all selected non-members together. A checkbox selects a chat; the Add action saves membership. Clearing search then shows the saved family members. The destination selector and **Lägg till i familj** remain available for moving a selection from any view. You can also drag a selected row to a family in the left menu; dragging an unselected row moves only that chat. **Ta ur familj** or dropping on **Utan familj** removes membership. Ctrl-click or Cmd-click toggles single families and Shift-click selects the visible range from the last plain click (Ctrl+Shift-click adds the range to the selection). On a phone, **Välj flera** makes each tap add or remove a family. With several families selected, choose **Slå ihop valda familjer**; the first selected family becomes the destination. Rename with **Spara namn**. **Ta bort** deletes every selected family (the button shows the count) after a second press on **Bekräfta** and releases their chats, leaving the conversations in their provider apps. The all-conversations and unassigned entries are never deleted.

The native Claude panel creates groups from marked chats. **Spara namn** renames the selected group without replacing its members. These organization actions never send messages to member chats.

**Väntar på dig** uses explicit provider signals. For Claude, it requires a nonempty `postTurnSummary.needs_action` while the agent is not running; result categories such as `review_ready` and `blocked` do not qualify. For Codex, it means that the latest turn contains structured question cards that have not received their matching replies. A final response does not dismiss those cards, and the status stays visible while the agent continues background work. Reply envelopes resolve each question by its request id and question index; accepted steering replies also count. A later turn or accepted regular user text retires earlier cards from the waiting status; this does not imply approval or an answer to their content. Codex can retain several user interactions within one turn. Empty messages, malformed reply envelopes and pending steering leave waiting cards intact. Pending cards remain actionable regardless of chat age. Ordinary prose, unread messages and completed responses without cards do not create a waiting status. A recorded usage-limit stop retains precedence.

Codex labels prefer the saved database name, then the legacy name index. If the database title contains only technical context or a structured reply, a readable label is derived from the saved original-task preview. A usable database title is retained. Preview labels follow the same context removal and length limit as other fallback labels. These reads do not rename chats in Codex.

## Bulk names, archive and deletion

The **Konversationer**, **Arbetar** and **Väntar på dig** overview cards are keyboard-accessible shortcuts. Each opens nonarchived conversations with its corresponding status, clearing family, project, source, search and tag restrictions. Archived chats are excluded from snapshots, overview counts, family counts, lists and search. Listing or opening a view never restores a chat. The status choice is retained per browser like the status menu.

Select conversations with their checkboxes, then choose **Byt namn på markerade…** above the list. The dialog freezes those exact ids across pages and filters. Add, replace or remove a literal prefix or suffix, replace all occurrences of literal text, or choose **Sätt work item-prefix**. Text matching is case sensitive; adding an existing identical prefix or suffix leaves that name unchanged. Every old and proposed name is shown before **Spara namnen**. Empty names, control characters, surrounding whitespace and names longer than 200 characters prevent saving. Up to 1,000 conversations can be processed together.

The work-item picker reads items assigned to the authenticated ADO identity using `System.AssignedTo = @Me`. Search the returned ids, titles, types, states and projects, then select one item. Its id becomes `#ID – ` on every selected conversation while each conversation keeps its own subject. An existing leading `#ID` prefix is replaced, including spacing and dash variants. Numbers within the subject are preserved.

Choose **ADO-konto** in the top bar to sign in and read assigned work items without selecting a conversation. The same account and picker serve the bulk naming dialog. On Windows, the picker first reads its configured credential target in Windows Credential Manager and otherwise tries the current Windows identity. If authentication is required, sign in in the dialog; Enter in the username or password field also submits sign-in. Successful explicit sign-in saves the credentials in Windows Credential Manager; the collection's `ado-connection.json` stores only the endpoint and project. An optional `ado` object in the private server configuration takes precedence and accepts `collectionUrl`, optional `project` and optional `credentialTarget`. The default credential target is `CommandCentral:ADO:<collectionUrl without trailing slash>`. Set `credentialTarget` to an existing compatible generic Windows credential to reuse it. Only HTTPS collection URLs are accepted, and authenticated reads refuse redirects. Passwords travel through local request/child stdin and are cleared from the form; they do not enter collection JSON or process arguments.

Names are saved through Codex Desktop's tool API or in the enumerated native Claude Desktop/Gemini metadata. Codex Desktop must be running and `bridgeRoot` configured. Claude metadata changes require an idle turn; Gemini stores the visible name as its session summary. Results are shown per conversation. **Ångra sparade namn** reverses confirmed successful changes using their reviewed current names. If a name changed since preview, that row reports a conflict. Interrupted requests remain uncertain and never retry automatically. Native metadata files retain fields unknown to this app; concurrent provider writes or schema changes can prevent confirmation.

**Arkivera markerade…** and **Radera markerade…** use the same exact selection. Confirmed archived or deleted chats disappear from the list on confirmation and remain absent after refresh. Command Central offers no archive view or restore button; restore an archived chat in its provider app if it should appear again. Codex uses its Desktop archive/delete tools; Claude archives through its native archive flag, and deletion removes the selected Desktop metadata and located CLI transcript. A Claude chat started from Command Central is archived in its creation receipt, and deletion removes its transcript. No provider app can restore such a chat; the `unarchive` operation of the `manage-chats` action does. Gemini archive actions are shown as unavailable; deletion removes all enumerated native copies of the selected session. Known running turns are blocked. Every deletion dialog lists the full selection and requires a fresh checked confirmation. Codex also requires its own approval of the named chat and can delete attached subagent/side chats. A provider confirmation request is displayed separately from completed deletion.

The dialog shows queued, running and completed targets while a batch executes, with a progress bar read from its saved receipt independently of the mutation queue. Confirmed results remove the completed targets from the visible rows before the full source refresh. Codex lifecycle requests reuse the discovered Desktop connection within the server process; a failed connection is discarded without replaying the action.

Provider archives retain the conversations independently of Command Central. A running Claude Desktop can retain native archive metadata in memory after a file update; its own archive controls determine the state of an already loaded session.

Native action intent and per-chat results are persisted in `rename-<requestId>.json` and `lifecycle-<requestId>.json`. Reusing the same request id returns the recorded outcome; it cannot repeat a native action. Delete intent in `chat-lifecycle.json` prevents a creation receipt from adding a removed native conversation back into the dashboard. These records contain chat identities and names and belong with the private collection data.

## Family change history

The **CHANGED_BY** column shows the last recorded actor and interface for each chat; the list leaves it out on a phone's screen. Expand it to see timestamps, the action and the previous and resulting family. Moves, creation assignments, replacement, merges, deletion and family renames are recorded in `dataDir/family-history.json`. Pins, sorting, checkbox selection, tag edits and ordinary refreshes do not change membership history.

The first read establishes a baseline: **Historik saknas** means that earlier changes have no recorded attribution. Subsequent reads compare the saved partition with the journal. A difference outside a recorded server action is attributed to **Okänd**, with the time it was detected. A process interrupted between writing the partition and its journal is detected the same way. The journal survives edits to the separate family file; malformed history is preserved and blocks mutations.

Dashboard and native panel requests declare a user interface; the agent adapter declares `agent`. These values identify the requesting interface, not an authenticated person. The CLI and undeclared clients remain unknown. The same request lock covers partition changes and journaling. All clients apply changes to the current saved partition rather than passing an earlier snapshot back into storage.

To message a chat or group, mark the recipients, review the recipient names, enter the message, and press **Skicka**. Enter in the browser's message field inserts a newline; it never sends. A message or reply over 20,000 characters stays whole in its field, with a line that says how long it is, and can be sent once it fits. Refreshing, opening either interface and source activity never send a message. The exact outgoing body passes the configured hygiene checker before the existing signed bridge is invoked. An audit rejection prevents sending, and the answer quotes the passages that stopped the message when the checker names them.

Each recipient gets its own outcome. `pending` and `accepted` mean delivery remains unconfirmed; `delivered` is a delivery receipt, not proof the requested work was completed. `blocked` means no usable current recipient address was available. `indeterminate` means the transport result was uncertain, including an interrupted send. Pending mailbox receipts are checked during refresh. Native acknowledgments that have no mailbox receipt remain unconfirmed.

A send request id is persisted before transport. Repeating that request returns its existing outcome. A failed or interrupted request is never resent automatically. A new press on **Skicka** is a new request and can intentionally send the same text again. Receipts store chat keys, timestamps, outcomes and bridge ids; they do not store the message body.

## Reading and answering a chat

Each Claude row offers **Kopiera id**, which copies the CLI session id used by the message bridge (`cliSessionId`), rather than the Desktop navigation id. Each Codex row offers **Kopiera länk**, which copies its full `codex://threads/<id>` link. A successful write shows **Kopierat** on that row; a clipboard failure stays visible and can be retried. A missing Claude bridge id disables copying without substituting another id. Copying changes neither chat selection nor provider state. Browser clients use the Clipboard API; the desktop client allows clipboard writes only from its verified dashboard's main frame and keeps clipboard reads denied.

**Öppna** navigates to a validated provider link independently of collection reads, family edits and sends. The desktop client opens the link through Electron's native shell API from the window receiving the click, so Windows can activate the provider instead of flashing its taskbar button. Its sandbox bridge accepts only links allowed by the same validator as the backend. Browser clients use the background server route. The requested chat alone shows **Öppnar…** while its request is pending; other chats and **Läs** remain available. The same state is shown in the reading view. A source read failure does not disable a known link. A button without a valid provider link explains that **Läs** can display the conversation here. Navigation requests stop waiting after 15 seconds and report an unconfirmed outcome without automatic retries. A successful response acknowledges the OS opening request; provider rendering and foreground activation require runtime verification. **Öppna** on a Gemini chat, or on a Claude chat started from Command Central, uses the reading view.

**Läs** on a Claude, Codex or Gemini row opens the reading view on the right. It shows the chat's latest 60 entries, oldest at the top, and **Visa äldre meddelanden** loads the previous 60. An entry is a message from the user or the agent, a reasoning summary, or a tool call. The first message sent to Codex through **Ny chatt** appears with the user messages. A direct Codex reply is marked delivered when the same message ID appears in the recipient's native history. The reply stays in the composer with its attachments until confirmation, including when Codex accepts it during a running turn. Context injected by the apps is left out. Messages are rendered as Markdown with `markdown-it`: raw HTML in a message is shown as text, and web and mail links open in the system browser. Any other link, such as an agent's reference to a file, is shown as its text with the address as its title, so a tap on it does not leave the page. A table keeps readable columns and scrolls sideways inside its message. Dragging the right edge of a column header, or Left/Right on it, changes that column's width, and a double-click restores it; the widths last while the message stays drawn.

The reasoning and tool calls between two messages form one **Arbetade** group, summarized as for example "3 kommandon, 1 verktygsanrop, 2 tankesteg". Expanding the group lists each step; expanding a call shows its input and output, shortened to 2,000 and 4,000 characters. A call shows **pågår**, **klar** or **misslyckades** when the store records its outcome. Each step starts with an icon for its kind, such as a command, an edit, a read, a search or a web lookup. A call that edits a file shows its line changes in place of its arguments, added lines in green and removed lines in red, with the two counts beside its title. For a Claude edit the changes are the replaced and the new text with two unchanged lines on each side; a written file is shown as added lines; a Codex file change or patch is shown as recorded. Codex records commands, MCP and other tool calls, file changes, web searches and reasoning summaries. Claude records tool calls with their results and thinking where the transcript keeps its text. A transcript that marks thinking as displayed updates holds the agent's progress messages there, so they are shown as its messages. A prompt typed while a turn runs is shown where it was queued.

While the chat's turn is running, a status line shows **Arbetar** with the agent's latest step. Every 3 seconds the view then asks only for what changed since its last read: the lines appended to a transcript, or the history rows added or updated since then. Only entries that changed are redrawn, and expanded groups and calls stay expanded. A hidden page stops these reads and catches up when shown again. Once the turn ends, the view is read again only with the dashboard's 30-second refresh. A turn counts as running only while the chat keeps recording entries, using the same 15-minute freshness rule as the chat status.

A Claude chat's status and **Senast aktiv** come from the app's session file, and from the transcript when it holds a later turn than the app recorded. That is the case for a turn the bridge starts in a sleeping chat, which runs outside the app: while it runs the chat shows **Arbetar**, and afterwards the app's earlier "waiting for you" summary no longer applies. A transcript written within the last 7 days is checked for such a turn; its write time alone is not counted as activity, because the app also writes other records to it.

Each page is read straight from the provider's own store, without a full source refresh and without the request lock:

- Codex chats read `thread_history_1.sqlite` read-only when its latest recorded turn is at least as new as the rollout file's last write, the same rule the chat status uses. Times are compared at the history's whole-second precision; ties prefer the recorded turn, so subsecond file timestamps do not hide an active history. One page is one indexed range on `(thread_id, rollout_ordinal)`, and the latest turn's status comes from `thread_turns`.
- Codex chats whose rollout is newer, or that have no history rows, look up `threads.rollout_path` in `state_5.sqlite` and read the rollout file from its end. An older rollout that Codex has packed into `.jsonl.zst` is unpacked in memory first, up to 128 MiB. A code-mode script is shown by the commands it runs.
- Claude chats find their session file, then the CLI transcript it names, and read that transcript from its end. A tool result is matched to its call on the same page.

A file is read backwards in 256 KB chunks, and one page scans at most 8 MB before it returns what it found with a cursor to continue. A line longer than a chunk, such as a prompt with pasted images, is read whole within that limit. No database is loaded whole, and no transcript but a packed one.

**Skicka svar** sends the reply through the same `send` action, hygiene check, bridge and request id as the message panel, addressed to that one chat. Enter inserts a newline. The line under the reply shows that request's delivery receipt and follows it through later refreshes. When the upload or the send fails, the line says why instead, until the reply is changed or sent again. A reply belongs to the chat it was written in: it goes there even if another chat is opened during the upload, and an unsent or failed reply waits there with its files and its choice of model, level and Daybreak while other chats are read. Such drafts are kept only until the page is reloaded. A reply to a dormant Claude Desktop chat queues the signed message, opens its existing Desktop session and signals its mailbox during startup. If Desktop cannot open the project, the receipt stays pending. Command Central leaves the process lifecycle to Desktop so the same chat has a single owner. **Inväntar kvitto** means the reply is pending and **Levererat** means the recipient hook received it. The reply appears in the conversation once the provider records it. For a minute after a reply the view reads the chat every 3 seconds and checks the receipt as the chat records changes.

When a paired, Titan-unlocked phone or the local dashboard sends a reply, the server issues a separate one-use reference for each native recipient. Claude's receiving hook checks the exact text and session against the local server, then quotes the operator's own instruction. A directly addressed Codex thread can retrieve that same original through the installed bridge verifier. The local dashboard route trusts its declared client: a local program can impersonate it, so it does not prove a human clicked. Agent and other local client declarations do not receive operator references. Each unclaimed reference expires after 24 hours or a server restart.

At startup the server publishes its loopback verifier address in the bridge state directory that it shares with the receiving hook when the bridge is configured. That file contains only the address. The one-use references and original orders stay in the server's memory.

For a Codex or Claude Desktop chat, **Modell** and **Thinking effort** above **Skicka svar** switch the chat together with the reply. The lists come from the same provider catalog as **Ny chatt**. **Behåll nuvarande** names the model and level the provider has stored for the chat, read through the `chat-settings` action from Codex's `state_5.sqlite` or Claude Desktop's session file; an unlocked phone may read them too. A level that the resulting model does not offer blocks the reply until the choice is corrected, also when the level is the one the chat keeps. A stored model that the catalog does not list cannot be checked this way, so any level in the catalog is accepted for it. The server repeats the check before it records or sends anything, and `send` accepts `model`, `effort` and `daybreak` for exactly one recipient. When the catalog or the stored values cannot be read, the lists stay locked and the reply is sent without a switch.

- Codex: the choice travels with the reply's own turn as the bridge arguments `--model` and `--thinking`.
- Claude Desktop: only the app can switch a chat. The server runs `claude-desktop-session-launcher/scripts/request_desktop_settings.mjs` under `skillsRoot`, which asks the Desktop operator chat to make the switch, and waits up to a minute in all for Desktop's session file to hold the chosen values. The operator chat is an open Claude Desktop chat that you set aside for this. Write its session id as `sessionId` in the JSON file `desktopOperatorFile`, by default `~/.command-chain/desktop-operator.json`. The script receives `--operator`, `--session`, `--model`, `--effort` and `--timeout`, with the model as the full id that Desktop stores, and prints JSON whose `status` is `operator-not-loaded` when that chat is closed. The reply is sent only when the values are in place. Otherwise the receipt line says why nothing was sent, and the text and the choice stay in the reply box. Other requests that change or refresh the collection wait during the switch.

For a Codex chat, **Daybreak** turns OpenAI's [Daybreak access](https://help.openai.com/en/articles/20001258-openai-daybreak-trusted-access) for approved security work on or off with the reply. The list is shown when Codex's catalog offers this account a model both with and without Daybreak. Turning it on needs such a model. When a chat with Daybreak on gets a model without it, the same reply turns Daybreak off, because Codex otherwise refuses the message; the form says so before you send. Codex follows the choice only in chats that its user started, so a chat that an agent created shows no list. The choice travels as the bridge argument `--daybreak on` or `--daybreak off`. The bridge reads Codex's own record of the turn and answers with `daybreak` as `applied`, `not-applied` or `unconfirmed`; the receipt line says when the choice was not used or could not be confirmed. A choice that cannot take effect stops the reply: the bridge answers `undeliverable` with the reason `chat-running` when the chat is working and `daybreak-not-set` otherwise, and the receipt line says so. The order register's reminders offer the same choice.

A slash at the start of a word in the reply lists the skills installed for the chat's provider, narrowed by the letters typed after it. The list comes from the `SKILL.md` front matter in the provider's user-level skill folder: `skills` beside the Claude transcript root, `skills` under the Codex home, or `skills` under each Gemini home. Choosing a skill writes its name into the reply the way that provider names a skill, `/name` for Claude and Gemini and `$name` for Codex. The reply reaches the chat as a bridge message, so the agent reads the name as a request to use that skill; the provider's own command expansion does not run. Skills in a project's own folder are not listed.

**Bifoga** adds up to 10 files of at most 50 MB each, such as photos, videos or documents. Before the reply is sent, each file is uploaded on its own through `POST api/attachments` and stored under `dataDir/attachments/<id>/`. The reply then carries the returned ids. The hygiene check covers the typed text. The delivered message ends with the stored paths, so the agent reads the files from this computer's disk and the bridge carries only text. A reply may consist of attachments alone. The chosen files stay listed until the reply's receipt is read. Stored attachments are private collection data and are kept until removed from `dataDir`.

The reading view draws pictures under the message or tool call that names them. A Windows drive path to a PNG, JPEG, GIF, WebP or BMP file counts when it is an attachment list line, a Markdown image or link, a path in code ticks, a `file://` link or a bare path without spaces; at most 8 per message. This covers the attached files of a delivered reply and images the agent shows, and a tool call such as Codex's image view or a Read of an image shows its picture when it is opened. The page asks the `image` action for each path once, and again for a picture that failed when a chat is opened; the server returns the file as base64 (at most 10 MB) and the page shows it as a `data:` image, so the phone's signed JSON transport carries it unchanged. The action reads only files with an image extension and returns no other file type. A missing, oversized or unreadable image is replaced by a note. Click a picture to enlarge it; a wide one then scrolls sideways in its own box. Images embedded in a transcript as base64 blocks are not shown.

## Tags and tag filters

Each tag has a color picker beside its name in the right panel. A chosen background is stored once, by normalized tag id, in `tags.json` under `tagColors`. Every matching chip and catalog label uses it, including tags assigned later and other browser/Electron clients. Text automatically uses black or white for contrast. `set-tag-color` takes a tag `name` and a six-digit hex `color`; null restores the default. Changing color does not change assignments or family membership.

The **Taggar** column edits each chat's independent tags. Type a tag and press Enter to attach it to that chat; an existing name is suggested from the catalog. The × on a chip removes that assignment. The right panel lists all registered tags. **Ny tagg** registers a name, and a name added directly to a chat also appears in that list. Select chats and check the desired tags, then use **Tagga markerade chattar** or **Ta bort valda taggar från markerade**. Removing assignments keeps the catalog entry available.

**Filtrera på taggar** applies while typing and combines with the title, project, provider and family filters. Names are case insensitive. Use `AND`, `OR`, `NOT`, parentheses and double quotes for names containing spaces or operator words. `NOT` binds before `AND`, which binds before `OR`. Adjacent terms imply `AND`: `video NOT paus` means `video AND NOT paus`. For example, `("Release Plan" AND test) OR arkitektur NOT paus`. An incomplete expression shows an error and retains the last valid filter.

The shared server stores the catalog and many-to-many assignments in `tags.json`, independently of the exclusive family partition. The `create-tag` and `tag-chats` actions use the existing request schema and central lock. Claude and Codex can read the catalog and apply the same actions through the agent client. Background source reads keep card dragging enabled; rows are not replaced during a chat or family drag.

## Phone access

A paired phone, unlocked with a Titan security key, can create chats, read, reply, archive chats and organize families and tags through a relay. Renaming and deleting chats stay on the computer. Tap **Ny chatt**, choose a provider, select a project or enter a folder's full path on the computer, enter the first message and tap **Skapa chatt**. The list shows Codex's saved projects by name and the other folders the listed chats work in. With Codex selected it shows only the saved projects. The project that the chat list is filtered on is chosen from the start, until you pick a folder yourself. The phone reads the model catalog for the selected provider. Desktop navigation and layout controls stay on the computer. A reply from the phone reaches the agents the same way as one from the computer, and the agents can run commands. The phone path is therefore closed unless it is configured, and only a request signed by a paired phone's own key and unlocked by a Titan is acted on.

Enable it with a `remote` section in the private configuration and restart the server with the installer:

```json
"remote": {
  "enabled": true,
  "port": 43124,
  "publicUrl": "https://relay.example/command-central/"
}
```

The server then opens a second listener on `127.0.0.1:<port>` for the relay. It answers only for the host in `publicUrl`, and a browser Origin, when present, must be that URL's origin. The relay forwards `<publicUrl>` to this port without the path prefix and passes the public Host. The web build uses relative paths, so the same build works under the prefix. Titan logins count only from the public URL's origin, unless `webAuthnOrigins` lists other origins in its place. List only the app's `android:apk-key-hash:<hash>` origin when the app performs WebAuthn natively; then no web page on the public host, including another service's, can produce a valid login.

Three things protect the phone path:

- **The phone's own key.** The Android app holds a non-exportable P-256 key, and its `CommandCentral` plugin signs every API call. The signature covers the method, the path relative to `publicUrl`, the time, a nonce and the SHA-256 of the body, in `X-CC-Device`, `X-CC-Time`, `X-CC-Nonce` and `X-CC-Signature` (format in `src/requestSignature.ts`). The server refuses a call that is more than 60 seconds old or 5 seconds ahead when its headers arrive, one whose body takes more than five minutes after that, a nonce it has seen, a call older than the server process, and any key it has not paired. A paired phone whose clock is wrong is told so. It checks the phone, the time and the nonce before it reads the body, and parses JSON only after the signature is verified. A phone browser has no such key, so the page there only offers to open the app.
- **Pairing.** **Koppla telefon** on the computer issues a pairing code and its QR code. The code works once, for ten minutes, and only the computer can issue one. The QR code opens `<publicUrl>#pair=<code>`; the code stays in the fragment, so it never reaches a server log. The app redeems it with its public key, signed by that key. The phone then shows a short fingerprint of its key and does nothing until **Godkänn** is chosen on the computer beside the same fingerprint, so a leaked code alone gives no access.
- **Titan.** Within ten minutes of approval the phone registers a Titan security key (WebAuthn). As in the other services that require a Titan, a PIN is required, only device-bound keys are accepted and synced passkeys are refused, and at most two keys are registered. A second key needs a Titan login from the last five minutes. A Titan login unlocks that phone for seven days. Until then the phone may only read its own status and log in. An action tapped on a locked phone says that nothing was done and opens the unlock dialog.

The computer's dialog lists paired phones, with their fingerprints, and Titan keys. **Godkänn** approves a waiting phone; **Spärra** unpairs a phone at once; **Ta bort** removes a Titan and ends the sessions it unlocked. Only digests of pairing codes are stored, with the phones' and Titans' public keys, in `dataDir/remote-access.json`. A wrong pairing code writes nothing.

Unsigned, the phone's listener answers only the static build and a `/api/health` without the data directory or configuration fingerprint. If `remote-access.json` cannot be read, the computer's dashboard still starts, the phone path stays closed and **Koppla telefon** says why. To close the phone path, set `enabled` to `false` and restart the server, or stop the relay.

### Android app

`mobile/` holds the Android app (Capacitor). The dashboard is built into the app, so the phone runs no page from the relay, and nothing on the public host or the relay can make the app sign a request. The app's `CommandCentral` plugin (`mobile/android/app/src/main/java/app/commandcentral/mobile/`) is its only way to the network:

- It sends to the `remote.publicUrl` fixed at build time and signs only an exact list of routes (`SignedRequest.java`). It follows no redirects and lets the page set no headers.
- A read that gets no answer is given up after 30 seconds, or 60 for a provider's model list, so that a lost answer does not stop the page. The answer to a send, a start or an archiving may take up to 11 minutes, and an upload has five minutes to arrive.
- Android's back button asks the dialog that was opened last to close, and one that is at work stays open. With no dialog open, or with the access dialog on top, it leaves the app.
- The signing key is a P-256 key in the Android keystore, in StrongBox where the phone has it, and cannot be exported.
- **Skanna QR-koden** scans the pairing code inside the app, so the code never passes through a web page or a link.
- Titan registration and login go through Android Credential Manager. WebAuthn then reports the app's signing certificate as its origin, `android:apk-key-hash:<hash>`.

Build it with JDK 21 and an Android SDK with platform 36:

```powershell
npm --prefix mobile install
powershell -File mobile/scripts/build-android.ps1 -SdkRoot <android-sdk> -ConfigFile <private-config-file>
```

The script bundles the dashboard, runs the app's unit tests and lint, and builds a release APK. It verifies the APK's signature and writes it to `mobile/release/`. The signing key is created once under `%LOCALAPPDATA%\CommandCentral\android-signing`, with its password protected by Windows DPAPI. Keep it: a new key changes the app's origin, and an installed app cannot be updated with another key.

The script prints two values to use before the first Titan login:

- `webAuthnOrigin`: set it as the only entry in `remote.webAuthnOrigins` and restart the server.
- `certificateSha256`: the relay serves it in `https://<publicUrl host>/.well-known/assetlinks.json`, so Android lets the app use Titan keys for that host. The statement is `delegate_permission/common.get_login_creds` for package `app.commandcentral.mobile`.

The dashboard changes only with a new APK; the pairing and Titan keys stay across updates.

To update the app on a paired phone, raise `version` in `mobile/package.json` and run the build script. It writes `mobile/release/latest.json`, and the server offers that release to unlocked phones through `GET api/app/update` and `GET api/app/package`, both signed like every other call. The app checks when it is shown, at most once a minute, and offers **Installera**. It downloads the package and keeps it only if the size and SHA-256 match the offer and the package name, version code and signing certificate match the installed app. Android's installer then asks the user, refuses another certificate and refuses a lower version. The first update asks Android to let the app install apps. A phone without an updating version installs the APK once by hand.

## Architecture

The Node HTTP server serves the built browser application and exposes `/api/health`, `/api/snapshot`, `/api/action` and `/api/attachments`. Action bodies are limited to 1 MiB and attachment uploads to the base64 size of a 50 MB file. Writes require the exact local Origin and JSON schema; Host validation rejects DNS rebinding. Static requests can access only the built asset allowlist. The server holds one complete build in memory, so rebuilding files cannot mix incompatible HTML and assets; restart the server to publish a build. Responses prevent caching and remote scripts. The server writes its loopback address and configuration fingerprint to `dataDir/web-server.json` for optional clients.

The plugin hooks use Claude's native `Pane`, `Input`, `Select` and `Button` controls. A host process calls `scripts/web-request.mjs` by argv, taking one JSON request on stdin. This client verifies the server address, health identity and configuration fingerprint, then uses the same HTTP API as the browser. Shared view logic preserves selections and stale source data in both interfaces. The one-shot `scripts/command-central.mjs` CLI remains available for backend diagnostics; it is not the plugin's connection path.

Command Central's backend is in `src/`. The `chat-core/` directory owns the Claude and Codex readers, SQLite readers, status rules, deep links and their contracts. Other applications can import these TypeScript modules through the package's `command-central/chat-core/*` exports. The package also exports its Node TypeScript loader as `command-central/loader`; its compiler is a production dependency.

The backend reads Claude session files and bounded transcript tails through those adapters. Source exceptions and raw transcript fields do not enter the display DTO. Codex names prefer the saved `threads.name` in `state_5.sqlite`; when it is absent or blank, the latest complete entry in `session_index.jsonl` supplies the name. Databases without the `name` column retain the same index fallback. When neither source has a saved name, the first-message database title yields a short label after injected IDE context and the attachment envelope are removed. Attachment prompts use the text following `## My request:`; attachment paths and document instructions never become the label. A readable original preview is used when the database title contains only a technical reply. A continuation summary without an actual title appears as **Chatt utan sparat namn**. Names that a provider displays only in memory after a failed save are unavailable to metadata readers. Source reads leave provider records unchanged; explicit rename, archive and delete actions use the native adapters described above. Source names, paths, URLs and identifiers are displayed without masking. Line breaks are folded for presentation, and the browser renders metadata as text.

Families and content-free receipts live under `dataDir`, with atomic writes. A write that Windows refuses because another program has the file open is tried again for about a second. The server serializes state reads and mutations; provider-model metadata reads run independently and coalesce concurrent requests for the same provider. A single exclusive `request.lock` protects copies, edits, creation and sends from concurrent external processes. Corrupt family data is preserved and blocks requests. After a process interruption, inspect the lock's recorded PID and receipts; remove the lock only after verifying its process has ended. Never remove a lock merely because a request is slow. Snapshot storage uses bounded cleanup within its own directory.

Messaging delegates to `agent-channel-bridge/scripts/mailbox_send.mjs`, including its Codex wake route. Claude's Desktop id is mapped to the session UUID used by its delivery hooks. For dormant Claude recipients the sender also receives the native Desktop id so Windows can open the matching app session while its delivery hooks claim the message. Recipient roles come from immutable command-chain bindings. Sender guards and inherited session identity remain in force. A role-bound host can reject the operator signature; use an unbound host for this human-operated panel rather than changing or bypassing role policy.

### Provider and client neutrality

Every feature works with whichever AI client the user runs: Claude Desktop, Codex Desktop, or the Gemini, Claude and Codex command-line clients. Each provider is optional and is enabled only by its own configuration.

- A configured provider gets the full feature set that its client supports: listing, reading, search, launch, reply with delivery receipts, order reporting from its sessions (including sessions Command Central started), and any workspace feature such as starting a thread from a card.
- A provider that is not configured is not offered in the interface, is refused by the server, and is never read from disk.
- No feature depends on a specific provider. A feature that starts, links or reads chats takes the provider as a parameter and validates it against that provider's configuration; a literal such as `provider: 'claude'` in shared feature code is a defect.
- Provider-specific behaviour, such as folder trust or session resume, is an optional capability of that provider. Other providers do not inherit its checks, warnings or file writes.

Review every change against each provider and client, and add a test per configured and unconfigured provider when a feature reads, launches or links chats.

## Validation

Run the full test suite on Windows. The provider-store adapters construct Windows filesystem paths. For Linux checks, run the type, lint, formatting and build commands, and select portable unit tests with `npx vitest run --maxWorkers=2 --exclude 'chat-core/main/sources/**'`. The portable adapter tests retain their platform conditions.

Run from the directory containing `package.json`:

```powershell
npm run typecheck
npm run lint
npm run format:check
npm test
npm run test:web
npm run test:agent
npm run test:standalone
npm run test:perf
npm run package:desktop
npm run test:desktop
npm run test:maintenance
claude plugin validate .
claude plugin test .
```

`test:standalone` copies only this tool into a temporary directory, installs its locked dependencies, runs the package checks, builds the dashboard, removes development dependencies and starts the actual server against invented Claude and Codex stores. It verifies HTTP reads and persistent family/tag writes using the installed production dependencies.

Type-check the mod separately against the engine's own declarations. After Claude loads it, use the editor configuration generated by Claude. Before a first load, point an external TypeScript configuration at that Claude version's `types/claude-code.d.ts` and this mod's `hooks`, `tests` and `types`; use ES2023, strict mode, no DOM library, JSX factory `h`, and no ambient Node types. Do not copy the engine's declarations into source control.

All test identifiers, account fields, paths, timestamps and transcript content are synthetic.

The local tests cover metadata fidelity, native title precedence, family ordering, transitive grouping, malformed storage, concurrent locks, audit rejection, duplicate send requests, uncertain delivery and the package dependency boundary. HTTP tests exercise the actual loopback server, request boundary and optional client with a synthetic backend. Browser tests use Playwright's headless Chromium (`npx playwright install chromium`, once and after a Playwright upgrade) to exercise grouping, live search, Enter, ordering, pins, explicit send, receipts, stale data and a narrow viewport. All automated send tests use synthetic executors; none send messages to real chats.

Source relationship parsing, the metadata-only SQL path and the guarantee that provider stores remain unchanged are tested in this package alongside the shared readers. Claude's plugin tests mount the real hook implementation on Desktop and terminal surfaces with synthetic backend responses. They prove interface and request behavior within the engine's test harness. They do not prove installation, painting in the running Desktop app, deep-link focus or a real recipient's delivery hook.

## Performance budgets

`npm run test:perf` checks the server and the dashboard against fixed budgets and prints each measured value next to its budget. It runs apart from `npm test` because its synthetic store takes about a minute to build: 400 Codex threads, a 286 MB history database, 300 Claude sessions, and 24 transcripts and rollouts of 16 MB each, all invented. The large files are kept in the system temp folder (`command-central-perf-store-v1`) and reused by later runs; delete that folder to rebuild them.

- **Refresh:** the bytes the process reads and writes, its CPU time and the wall time of one source refresh, both the first one and the following ones, while the Codex state database changes between refreshes. A later refresh reads the tails of recently touched chats and changed metadata, opens the Codex state database in place and writes next to nothing.
- **Live tick:** what one change read costs for a running Claude transcript and a Codex history thread. It reads only the appended lines or the changed rows through the `(thread_id, updated_at_ordinal)` index.
- **Memory:** heap and resident memory over 200 refreshes with live ticks, and the resident memory of the real server process, both busy and idle.
- **Idle:** a server process with no requests reads and writes nothing and uses no measurable CPU.
- **Dashboard:** over 200 live ticks, a tick without news leaves the list unchanged, a new step changes at most two entries, and document size and script heap grow only with the steps shown. Live reads stop when the turn ends, the view closes or the page is hidden.

Process IO comes from the operating system's per-process counters, CPU from `process.cpuUsage()`, and memory from `process.memoryUsage()` and the process working set. Bytes read by the conversation readers are counted through a wrapped `ReadOnlyFs`, and the dashboard figures come from Chromium's DevTools protocol. The budgets are named constants at the top of `tests/server.perf.mjs` and `tests/client.perf.mjs`, each with its reason.

The TypeScript loader keeps transpiled modules in `node_modules/.cache/ts-source-loader`, keyed by their source. A server whose sources are unchanged therefore starts without loading the TypeScript compiler.

## Limits

The sources cover local Desktop Code sessions, the Claude Code sessions that Command Central started and Codex's top-level threads. Archived records remain available internally for native lifecycle actions but are excluded from the published snapshot and search results. Ordinary Claude web conversations and provider history outside the configured stores are not enumerated. Status follows the shared chat-core heuristics. Source failures retain the last successful rows in the open panel and mark them as stale; the last-read time remains visible. The source schemas and Claude's mod API can change after an app update.

Check the live browser against the configured sources after starting the server. A visible native panel check, deep-link focus and a human-initiated send with a real receipt remain separate acceptance checks.

## Organize from Claude or Codex

`scripts/agent.mjs` accepts structured organization requests through the running server and returns the result as JSON. Agent mutations require a configured bridge identity guard. Claude's `/command-central` opens the native panel after installing the optional plugin.

The agent CLI takes one JSON request on stdin and accepts `--config <private-file>` and `--search <text>`. Without `--config`, it uses `COMMAND_CENTRAL_CONFIG` or the private client file under the user's local application data directory. Supported structural actions are `save-group`, `move-chats`, `merge-groups`, `rename-group` and `delete-group`; `snapshot` reads, and its `projects` lists the folders a chat can start in. `create-chat` requires a provider, project folder, first prompt and request UUID, with optional title, family, model and effort. The agent adapter refuses `send`, and existing identity guards remain active. A chat reports on its orders and registers an order the human gave it with the `orders` commands `report` and `register`, and reads the register with `list`, without the operator role; the adapter sets the reporting chat from the provider's environment. The `command-central-orders` skill describes the request format (see [docs/order-register.md](docs/order-register.md#reports-from-chats)).

## Create provider chats

Choose **Ny chatt**, select Claude Code, Codex Desktop or Gemini CLI, then supply a project folder and first message. The chat name is optional: omitting it leaves native provider naming enabled, with a short prompt preview displayed until native metadata is available. Select an optional family, model, supported thinking effort and, for Codex, Daybreak, then press **Skapa chatt**. Opening the form reads model metadata; changing provider sends no prompt. A first message holds at most 20,000 characters; a longer one stays in the form, which says how long it is.

Codex Desktop starts chats only in projects saved in Codex, in the project's first folder. A Codex chat in another folder and any chat in a folder that does not exist are refused before anything is created, and the dashboard shows the reason.

In Electron, click **Projektmapp** or **Välj projektmapp…** to open the native directory dialog. Cancelling keeps the existing path. The browser accepts a typed absolute path; the native picker is exposed by the Electron client's sandboxed preload.

Model choices come from the installed providers: Claude's SDK initialize response, Codex's local account-bound model cache and Gemini CLI's exported model registry. The form shows their source and read time. Model and effort can be selected in either order. The effort list contains the provider's declared levels, and incompatible model options are disabled. A chosen level survives model/provider changes and catalog refreshes; incompatible combinations retain both choices, explain the correction and prevent submission. When a catalog cannot be read again, the models read before stay in use. **Daybreak** follows the same rules for Codex models and needs an explicit model to be turned on.

When an effort is chosen with **Providerns standard**, the form shows the resolved default. Gemini reads the selected project's native settings, respecting workspace trust, or its user settings when no folder is selected. Selecting a folder refreshes this metadata for Gemini. Claude's declared default alias is used when available. An unknown default requires an explicit compatible model. Before creation, the server validates in the target project and pins an effort-only request to the concrete declared default so the launcher and later resumes preserve the choice. Catalog reads are coalesced per provider, configuration and project folder.

Gemini thinking levels come from Google's public [thinking capability table](https://aistudio.google.com/docs/thinking), intersected with the installed CLI's models that use `thinkingLevel`. Models using a token budget, automatic aliases and models without documented levels retain the provider default. If the capability source is unavailable, the catalog explains the failure and offers the provider default. Its registered model list does not establish account entitlement. Explicit model/effort combinations are checked against the catalog before creation.

Gemini's chosen level is stored in the creation receipt and reused for later dashboard messages. Its CLI adapter uses a child-process Node preload to adjust the selected main-chat model's native `ModelConfigService` result. The provider's model resolution and access checks still run. Helper models and fallback models retain their own settings. Existing Node options are preserved; unrelated Node subprocesses skip the adapter. The installed CLI and global or project settings files are unchanged. The adapter is checked against the installed CLI's configuration and request translator without a remote inference call.

A Claude chat starts through `claude-desktop-session-launcher` under `skillsRoot`. Its `scripts/launch_desktop_session.ps1` receives `-Folder`, `-PromptFile`, `-TaskKey`, `-FromCommandCentral`, `-Model` and, when chosen, `-Name` and `-Effort`. It starts one live Claude Code session, decides its permission mode and prints a JSON receipt with `working`, `sessionId`, `launcherExitCode` and `transcriptPermissionMode`. `working: true` means that the chat exists, also when the launcher exits with an error because it could not confirm the chat in every app. Exit code 5 means that the session has its assignment but had not answered in time; the chat is then listed although the start is reported as unconfirmed. The request UUID is the task key, so a repeated request never starts a second session. The chat has the source `claude-cli` and the key `claude-cli:<session id>`. Command Central lists only the sessions it started itself, and reads their status and messages from the transcripts under `claudeTranscriptRoot`. The title and the archive state are kept in the creation receipt, because no provider file describes the session. **Öppna** shows the reading view, since an app link would start a second process for the same session. If Claude Desktop later keeps its own record of the session, the dashboard still shows one chat under the same key. These chats never show **Väntar på dig** or **Oläst**, because nothing records either.

The session's process ends after a while without work. A reply or a reminder then starts its next turn through the bridge's `--cli-resume`, in the permission mode from the receipt. Without a mode in the receipt the message waits in the chat's mailbox, so that no turn runs with more permissions than the chat was given.

Configure `skillsRoot` for the Claude and Codex launchers. A Codex chat starts through `codex-desktop-session-launcher/scripts/launch-session.mjs`, which receives the project folder, title, prompt file and the choices made. When the title field is empty, Command Central uses a short title from the first message. Naming the chat lets Codex Desktop load it before the first message and apply the selected Daybreak setting. The JSON receipt includes `threadId` and, when the chat has a Daybreak choice, `daybreak`. An unconfirmed start retains any thread ID returned by the launcher. Configure `geminiCommand` as an argv prefix appropriate to the machine. For a Gemini CLI installed in WSL, use `wsl.exe`, `--exec` and the absolute Linux executable path as separate array entries. Authentication remains with the provider's existing installation.

Creation records intent before calling a provider and never retries an uncertain result automatically. Repeating its request UUID returns the previous outcome. When a start got no answer, the dashboard repeats the UUID if the same form is submitted again, so no second chat is started. Initial prompts are audited before launch and removed from temporary input files afterward. Provider answers are not stored in metadata receipts. Gemini history is read from the native user home and, when configured, the selected WSL distribution. Set optional `geminiHomes` to explicit `.gemini` directories to override discovery, or `[]` to disable enumeration. Sessions are deduplicated by id, retaining the newest copy. Both **Läs** and **Öppna** on a Gemini result open its reading view; replies resume the CLI in that session’s own home and project. An older session with no recoverable project marker remains searchable and readable, with the missing project explained beside its disabled reply action. Automated creation tests substitute executors and do not start real provider chats.

## Local session sources

Set `providerHome` to the absolute home directory of the local user whose agent sessions should appear. Restart the server. The **Källa** filter lists Grok Build, Grok Bot, Kimi Code, Muse Code and Antigravity. Use **Läs** to read local messages, **Kopiera id** to copy the native ID, and **Agentverktyg** to select the corresponding session. Native files take precedence over duplicate bridge journals. Grok Bot only lists bridged work. Grok's recent activity is an estimate from the local update stream. An explicit completion marks the session idle. Headless sessions and subagents are included even if a provider's own application omits them. A session with no readable local transcript cannot be displayed. The option also makes these conversations available to authorized dashboard clients.

## Agentverktyg

Open **Agentverktyg** on the computer to control Google Antigravity, Kimi Code, Grok Build and Muse Code. Choose a provider and a local project directory. **Kontrollera CLI** reads the installed version without sending a prompt. **Lokala sessioner** lists native transcripts by modification time. Choose an entry to read it. **Öppna CLI** starts Windows Terminal in the selected folder and resumes the chosen session, or starts fresh when the session field is empty. Choose the original project for project-scoped sessions. A selected project also opens in Cursor or Antigravity IDE. Desktop shortcuts target the standard per-user Windows installs, including Cursor for Grok Build and both Antigravity apps. Muse opens the personal web app. Its login and plan are separate from Muse Code.

For managed turns set `skillsRoot` to a directory containing the optional `agent-channel-bridge` provider adapter and `agent-chat-follow` scripts. These use the existing CLI accounts. Install Python on the server's PATH for history and follow. Choose **Ny session** or supply the complete ID of an idle session. **Skicka** starts a background turn and **Begär ACK** checks an exact, unique reply. Both can consume quota. **Stoppa uppdrag** targets only a process tree started by this server. Closing the panel leaves the work running. Process controls last until the server restarts. Check history before retrying an unconfirmed turn.

**Läs historik** and **Sök** return up to 250 excerpts from local transcripts. The same turn may appear in multiple sources. **Följ** reads new messages incrementally while the panel is open. Consecutive bridge fragments from the same assistant share one expandable message. The project and session ID determine the target. Opening a desktop app does not attach to its active chat. Sessions that only exist online are outside the local transcript index. These controls are separate from the main family list and are unavailable on the phone.

### Grok Bot

Choose **Grok Bot** separately from Grok Build. Open the Windows app, sign in and create a personal webhook routine. **Koppla rutin** launches the optional Agent Bridge setup in Windows Terminal. It stores a local routing ID and credentials outside the dashboard. Select the ID to address that routine, or leave it empty when only one is configured. The cloud Bot receives the submitted message without a local project path. Cancel remote work in Grok Bot.

An accepted webhook alone does not confirm execution. A correlated reply must arrive through the configured return folder for a verified acknowledgement. **Brygghistorik**, search and live follow cover the local bridge journal. They cannot read unrelated cloud chats.

## Electron app

`npm run desktop` runs the Electron client from source. `npm run package:desktop` builds `dist/desktop/win-unpacked/CommandCentral.exe` with the generated application icon. The app loads the same local URL as the browser. Its renderer has sandboxing and context isolation enabled, with Node integration disabled. It can start the configured server if needed; closing the app leaves that server available to other consumers.

Ctrl+R and Ctrl+Shift+R reload the dashboard without cached resources. Startup failures identify the failing stage and write details to `startup.log` in Electron's user-data directory. UTF-8 JSON configuration files accept a Windows byte-order mark. `--headless` keeps the Electron window hidden for isolated verification.

The installer writes only the user's application directory, private client configuration and the Command Central Start Menu and Startup shortcuts. Run it after explicitly choosing installation and login startup:

```powershell
./scripts/install-desktop.ps1 -ConfigFile <absolute-private-config> -Node <absolute-node-executable> -DataDirectory <chosen-absolute-data-directory>
```

Choose the data directory deliberately on each machine. `-DataDirectory` is mandatory, must already exist and must match `dataDir` in the private server configuration. For a new collection, create that directory deliberately before installation; for an existing collection, select its restored directory. There is no default or fallback data location. The installer validates this choice before replacing any installed files.

It installs under the user's local `Programs/Command Central` directory and records `repoRoot`, `configFile`, `node` and the selected `dataDir` in `CommandCentral/client.json` under local application data. This file is the machine's connection settings, separate from the collection in the chosen data directory. Back up the collection and its private server configuration. This is a thin client installation: the configured server directory and its dependencies must remain available. Existing replaced configuration and shortcuts are backed up in a separate backups directory. The shortcut targets and icon are read back after creation.

The dashboard displays **Dataplats** so the active location can be checked. The app rejects a missing or mismatched machine selection before contacting a server. The app, server and storage lock never recreate a missing data directory: restore it before starting again. Losing `client.json` requires reinstalling with the explicit existing collection path; it does not initialize another collection. Existing installations must be run through the installer once with `-DataDirectory` to acknowledge their location.

Close the installed app before updating; the installer checks its processes before replacing files. It restarts the shared Node server under the normal request lock, verifies the replacement's health and reuses its port. It waits up to one minute for the old server to exit and up to three minutes for the replacement to answer, which covers startup on a fully loaded machine; a replacement that misses that deadline is stopped and leaves no server running. A running server is replaced only after checking its listening PID, Node executable, entry point, configuration path and health identity. A dead descriptor can be reused when its port has no listener. An active request lock or an unrecognized server blocks replacement. Family, tag and receipt data remain in the configured data directory. `test:maintenance` verifies this path on Windows with isolated data and actual server processes.

## Maintainers and license

[Kim Jansheden](https://github.com/kimjansheden) and [MrRietz](https://github.com/MrRietz) maintain Command Central. Open a pull request for changes. Use synthetic data in tests and keep private configurations and chat histories out of submissions.

Command Central is available under the [MIT License](LICENSE). By contributing, you confirm that you have the right to submit your changes under this license.
