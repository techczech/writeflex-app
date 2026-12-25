# Changelog

## [0.29.0-alpha.21] — 2026-12-25

This version keeps the words in an open box in more cases, closes although a document never arrives, and makes the Mac app about 180 MB smaller.

### Fixed
- If a box held an edit that WriteFlex cannot use, for example a table with everything deleted, and you went to another document, the edit was lost without a message. WriteFlex now stops once, says that the edit could not be saved, and leaves the box open. This holds for tabs, Quick Open, Files, older versions, new documents and the parts of a Folio. If you do the same again, WriteFlex goes on without the edit.
- Words in an open box could be lost when WriteFlex itself changed the document, for example to repair a link after a rename, or when you accepted a suggestion above the box. The box now stays open with your words in it. If the change is to the text of the box itself, you see **Changed on disk** above the document, and both texts are kept until you choose.
- If you typed while WriteFlex was saving a status or a tag to the same document, it did not tell you that the file and your text now differed. It now asks which one to keep.
- A document that is deleted outside WriteFlex keeps its tab while a box in it holds words you typed.
- On a Mac, WriteFlex kept running after its windows had closed if a document never arrived from the cloud. An update could not install either. WriteFlex now closes, and saves what you typed in other documents first.
- If a change to your settings never finishes saving, you can now quit again after five seconds, and WriteFlex closes.

### Changed
- The Mac app takes about 180 MB less space, because some packages are no longer in it twice. Nothing you can see or use is meant to have changed. If an icon, a diagram or an export is missing, please tell us.

### Added
- If WriteFlex is slow to close, its log says what it was waiting for: only kinds, times and numbers, never the name or the words of a document. On a Mac the log is `~/Library/Application Support/writeflex-desktop/main-process.log`. If WriteFlex does not close, please send us its last lines. Read them before you send them: other lines in the log can name a folder or a document.

**Before you update:** press **Done** in any open table, diagram, code or metadata box. The update starts from the version you have now. Alpha.18 and earlier lose the words in an open box when you update. Alpha.19 and alpha.20 save them, but can still lose an edit that they cannot use, such as an emptied table, or words you type while WriteFlex changes the document.

### Known limits
- WriteFlex still waits before it closes in some cases: when it is reading documents for the file list, or saved versions, and one of them does not arrive; and when so many reads are waiting that nothing can be saved. On Windows it waits for any document that has not arrived.
- Twice in our tests of alpha.20, WriteFlex did not close in time. We found and repaired one cause. It fits the first case, but we could not prove that it was the reason. The second case is not explained. If WriteFlex does not close on your computer, please tell us.
- WriteFlex cannot use some edits, for example a table with everything deleted. It tells you and stops once. If you then save, close, quit or go to another document again without changing the edit, that edit is lost. The document keeps the table it had.
- In a mind map box, **⌘↵** saves your words but also adds an empty branch. Click **Done** instead, or delete the branch afterwards.
- Opening a vault still reads every document, so OneDrive downloads the missing ones. Opening the page of a folder reads the documents in it. The file list and Search do not.
- We tested documents that do not arrive with imitation files only, not with a real OneDrive download.

## [0.29.0-alpha.20] — 2026-12-25

If your vault is in a OneDrive folder on a Mac, some documents may be only in the OneDrive cloud, not synced to this computer. WriteFlex now shows you which ones, and tells you when it is waiting for one.

### Added
- A cloud icon marks each document in Files that is only in the OneDrive cloud, not synced to this computer.
- A message below the file list appears when more than a tenth of your documents are missing here. It says how many, how much space they need, and how to keep the whole vault on this Mac. It also tells you when documents that were here have left, and when the disk is nearly full. You can hide it.
- If a document takes more than a second to arrive, you see a page that says so. It also tells you if OneDrive is not open or your Mac is offline. You can work in other documents meanwhile.
- When many documents are missing, Search says how many it could read. It finds the others by name only, and does not download them. It searches again when they arrive.
- The Versions tab says when more than a tenth of the saved versions are missing here. The Sync tab says when the vault is in your OneDrive folder.
- There are four new commands in the command palette: **Keep the vault on this Mac…**, **Open OneDrive**, **Open Storage settings** and **Hide the OneDrive message**.

### Fixed
- While a document was still loading, some commands could change the document you had open before it. Now they do nothing until the text is there, and say so.
- Words typed in an open table, diagram, code or metadata box were lost if you went by keyboard to a document that was still in the cloud and then quit. WriteFlex now saves them.

**Before you update from alpha.18 or earlier:** press **Done** in any open table, diagram, code or metadata box. Those versions lose the words in an open box when you update.

### Known limits
- We tested this with imitation files only, not with a real OneDrive download. If something looks wrong with your own OneDrive folder, please tell us.
- WriteFlex recognises only OneDrive, and only on a Mac. It says nothing about iCloud Drive or other services.
- Opening a vault still reads every document, so OneDrive downloads the missing ones. Opening the page of a folder reads the documents in it. The file list and Search do not.
- If you quit while a document is still arriving, WriteFlex may not close until it is there.
- In one of our 17 test runs, WriteFlex had not closed 30 seconds after it was asked to quit. The documents were intact just before that; we did not check them again afterwards. We do not know the cause yet. If this happens to you, please tell us.
- WriteFlex cannot use some edits, for example a table with everything deleted. It then tells you and stops the first time you save, close or quit. If you close again without changing the edit, or switch to another open tab, that edit is lost.

## [0.29.0-alpha.19] — 2026-12-24

### Fixed
- Words typed in an open box were lost if you did not press **Done** first. This affected tables, metadata, code, diagrams, mind maps, SVG drawings and queries, and it happened when you quit, closed the window, switched vault from the keyboard, pressed Update or went to another document. WriteFlex now puts the words into the document first. ⌘S saves them too; before, it did not.
- If you switched tabs from the keyboard with a table edit unfinished, the edit could go into an identical table in the other document. It now stays with its own document.
- If another program or a sync changed the document while you were typing in a box, your words were lost. Now the box stays open and WriteFlex tells you that the file changed. **Keep mine** and **Merge** keep your words; **Reload** drops them.
- Renaming a folder in Files with its Index Note open could close the note's tab, or leave typed words in a tab that could not be saved. The tab now follows the note to its new name. Links to the Index Note, and links inside it, are repaired in more cases.
- If another program put a file at the new name just as WriteFlex renamed or moved something, that file could be replaced or deleted. WriteFlex now checks the name again at the last moment, and leaves the other file alone.
- If you renamed a document and then undid or redid an agent's suggestion in it, WriteFlex could change a different document under the old name. It now changes the document you see. Redo also keeps changes that another program made to the document in the meantime.
- If you declined a tracked change and went to another tab straight away, the declined text might not be saved. It is now.
- A dropped or pasted file could land in the wrong place if you typed while WriteFlex was reading it. It now goes where you dropped it.

**If you cannot update yet:** earlier versions lose the words in an open box. In alpha.17 and alpha.18 we confirmed this when you quit, switch vault from the keyboard or press Update. The stable version 0.28.0 loses them when you close the window or go to the next document from the keyboard. Other earlier versions are probably affected too. The notes for alpha.18 did not mention it. Press **Done** in the box first, also before you update to this version.

### Known limits
- WriteFlex cannot use some edits, for example a table with everything deleted. It then tells you and stops the first time you save, close or quit. If you close again without changing the edit, or switch to another open tab, that edit is lost.
- Words typed in a box may not be kept if WriteFlex is still repairing a link, or adding a suggestion you accepted, higher up in the same document. Wait a moment before you open a box.
- If you type in a document inside a folder while you rename that folder, WriteFlex may say that the document changed on disk. Your words stay in the window, but are not saved until you choose **Keep mine** or **Merge**.
- If you open another document while an older version is shown, you may have to click in the text before you can type. No text is lost.

## [0.29.0-alpha.18] — 2026-12-24

### Fixed
- A document could be overwritten with an older version of itself. If you opened an older version of a document, went to another document and came back, WriteFlex showed the old text as if it were the current document. The old text could then replace the newer file, even if you did not save: when you closed the tab or the window, quit, or switched vault. It could also happen by itself within about a second, if Track my changes was off in the first document and on in the second. Renaming a document while an older version of it was open could do the same damage.
- Going to another document while an older version was open could also lose the undo history of the first document, and changes in it that had not been saved yet.
- Find and Replace, and some other editing commands, could change an older version although it looked locked. If WriteFlex then crashed, that text could be written over your document. These commands now do nothing there and tell you why.
- A table or another block opened for editing inside an older version could write into your current text. Blocks no longer open for editing there.
- If another program or a sync changed the open document exactly where you had deleted text with Track my changes on, WriteFlex could miss that change. Your next save could then write over it.
- A dropped or pasted SVG file could land in another document if you switched while WriteFlex was reading it. Now nothing is inserted, and WriteFlex says so.

Earlier versions, including the stable version 0.28.0, alpha.16 and alpha.17, have these faults. Until you update, choose **Return to current** before you leave an older version, and do not use Find and Replace or open a table for editing while one is shown.

If a document has gone back to older text, look in its Versions list. An earlier version may still hold the newer text, but this is not certain.

### Known limits
- If you open another document while an older version is shown, you may have to click in the text before you can type. No text is lost.
- If a folder's Index Note is open while you rename the folder in Files, its tab can close or keep the old name. The note itself is not overwritten.

## [0.29.0-alpha.17] — 2026-12-24

### Changed
- Files open at once while OneDrive is still downloading others. Before, a few unfinished downloads could hold up every other file, including files already on your Mac. A file that is itself only in OneDrive still has to download before it opens.
- Starting WriteFlex no longer freezes while version history downloads. The Versions list shows what has arrived and fills in as more comes.
- Saving no longer rewrites the whole search cache. WriteFlex now saves the cache at most every ten minutes, and when you close the window or quit.
- WriteFlex checks a synced folder for conflict copies more quickly.

### Fixed
- A file opened from Finder could leave a blank window.
- Search could say "No matches" before it had read every document.
- A keyboard shortcut could do nothing if WriteFlex saved a setting at the same moment.
- Editing shortcuts you had changed could be missing in the first document you opened, and could still work in other open documents after you reset them.

### Known limits
- If a download is completely stuck, WriteFlex can still hang when you quit.
- While version history is still downloading, renaming or moving a document can take up to 30 seconds. WriteFlex may then ask you to try again later; nothing is changed.

## [0.29.0-alpha.16] — 2026-12-22

Git sync is experimental and off by default.

### Changed
- Typing in long notes with many wiki links is faster.

### Fixed
- Git sync could miss an edit that kept a document the same length and landed within a second of a sync. The other Mac's version could later overwrite that edit with no conflict copy.
- After a crash, Git sync could in some cases stay stuck for good, including on USB sticks and SD cards formatted for both Mac and Windows.
- If the same line was edited on both Macs and WriteFlex crashed in the middle of a sync, Git sync now keeps the other Mac's version, as it does when changes arrive normally.
- When a document is held back because it is flagged as private, Git sync no longer writes its text into the vault's local Git store.

## [0.29.0-alpha.15] — 2026-12-19

Git sync is experimental and off by default.

### Changed
- Typing in long notes no longer lags. Flags and wiki links no longer make WriteFlex copy and re-read the whole note on every letter: in a 300 KB note, each letter went from about 50 ms to about 2 ms.
- Large folders open a little faster.
- Reading Room commands are now in the command palette, the shortcut sheet and Settings. No shortcuts are assigned to them.

### Fixed
- Git sync: when the secret check flags a document as possibly holding a password or key, that document is held back and the rest of your writing is still sent, instead of sync stopping.
- Git sync: after a crash in the middle of a sync, WriteFlex keeps the decisions you made afterwards and no longer gets stuck for good.
- A flag whose hidden comment ran over two lines could lock the window on the recovery screen at every launch.

## [0.29.0-alpha.14] — 2026-12-05

Git sync is experimental and off by default.

### Added
- WriteFlex brings its own Git. Experimental Git sync works without Apple’s Command Line Tools or Homebrew.
- The Sync tab’s Recent activity list shows what sync did on this Mac. The `writeflex sync-report` command shows the same record.

### Fixed
- Renaming, using Turn back and creating a document now stay with the document or folder where you started, even if you move on before they finish.

## [0.29.0-alpha.13] — 2026-12-04

An alpha: early, and it can break.

### Fixed
- The review history refuses to rewrite a journal it could not fully read.
- Duplicate File refuses a document that changed while it was being copied, instead of writing part of it.
- Folio export to Word or HTML refuses a damaged contents list instead of including documents that were left out.
- Saving a Folio version stops when one of its parts cannot be read.
- The save preview no longer matches a Folio attachment it cannot read to the wrong version.
- Every request from the window to the app is now checked when it arrives.
- Actions that finish after you have moved on stay with what they started on: rename, Turn back, Export, a Reading Room bookmark, a Board query confirmation, Back and Forward after a rename, search results, and Accept and next.
- "Add all to the running order" says when it must wait, instead of doing nothing.
- Opening a Board, a folder or Manage Folio now runs through one owner, so a late open no longer takes you somewhere you have left.
- Experimental Git sync (off by default): the Sync panel shows the true state; turning sync off offers to send or keep unsent writing first, and Settings will not turn sync off while writing is unsent; sync commit messages now read "WriteFlex: 1 document from <computer>".
- The packaging check now requires each startup part separately.

## [0.29.0-alpha.12] — 2026-11-29

An alpha: early, and it can break.

### Fixed
- The check that keeps secrets out of WriteFlex's public source now refuses unless every file was scanned.
- An HTML or Word export no longer overwrites a file another program saved at that place meanwhile.
- Applying an older suggested change to a skill no longer overwrites newer edits.
- A failed backup helper build keeps the last verified one.
- WriteFlex opens normally when it cannot read view settings.
- Commands that finish late stay where you are: creating a file from the Files sidebar, and skill suggestions stay with the skill that asked.
- New files and folders cannot take Windows device names such as CON, NUL or COM1.
- After closing Actions Here, focus stays where you moved it.

## [0.29.0-alpha.11] — 2026-11-29

An alpha: early, and it can break.

### Fixed
- Git sync could send a document without the secret scanner checking it when the temporary folder's path contained `node_modules`.
- Git sync sent documents at paths the scanner skips by default (for example under `node_modules/`, `package-lock.json`, text files named `.pdf`, `.gitleaks.toml`) without checking them. Every document is now scanned wherever it sits, and sync refuses to send if the scanner cannot run.
- Marking or unmarking a Counted Collection no longer overwrites newer text that another program saved.
- The agent drafting a Folio no longer overwrites a newer Folio manifest.
- WriteFlex no longer crashes when it cannot store panel widths.
- Read Aloud no longer reads heading underlines aloud.
- Commands that finish late stay where you were: Manage Folio, opening a new document or Folio after creating it, Reading Room Shelf results and paper opens, and palette skills keep their document and conversation.
- Reading Room search takes the keyboard once, then follows you if you move on.
- Windows packaging no longer refuses the backup helper's files.

## [0.29.0-alpha.10] — 2026-11-28

An alpha: early, and it can break.

### Fixed
- Adding tags to a document in a Collection no longer overwrites newer text that another program saved to the same file.
- Switching a Folder Piece between one document and many no longer overwrites newer Index Note text that another program saved.
- WriteFlex no longer crashes when it cannot store the list of open tabs; the editor stays usable.
- Commands that finish late no longer land somewhere you have moved on from: Board opens, Scratchpad version opens, delayed folder opens, and Folio citation and flag actions.
- Open tabs follow files that are moved or renamed in a Collection.
- Folio Outline keeps its rows and the keyboard through a failed read, and running-order changes match the Outline you see.
- Folio comparisons stay open when a refresh fails.
- Collection filter commands and Open Outline put the keyboard where they say.
- A Folio chapter that is still loading no longer pulls the cursor away.

## [0.29.0-alpha.9] — 2026-11-27

An alpha: early, and it can break.

### Fixed
- Renaming a Folio part, or fixing its title from the Folio, keeps that card selected and the keyboard on it; ⌘Z undoes the newer title fix or move.
- Enter in Search opens a result of the search on screen, never a hit left over from the previous search.
- Files offers Try again when the workspace cannot be read, and keeps the last list it showed when a reread fails.
- Restoring a version: the safety copy made before a restore is labelled "Before a restore attempt", so History stays accurate when the restore is refused; an unreadable OneDrive version says how to download it first.
- Images dropped into an Area and then abandoned are cleared from the Collection on a later open, only when nothing refers to them.
- Reading back a named version no longer overtakes a later save.
- The review panel no longer redraws while no edits are waiting.

### Changed
- Folio: the view you open or switch to takes the keyboard; the toolbar stays inside its pane.
- Versions: Save version, Compare, Restore and Save as a copy sit right under the working copy; the unbuilt whole-Folio Restore buttons are gone.
- ⌘S confirms "Saved to disk · checkpoint kept in history".
- The command palette says why a greyed-out command is not available; Search and Folio reorder messages are plainer.
- Settings works from the keyboard; the Git sync and Backup pages explain which is which.
- Board: empty panels fold away and each stage keeps a usable width.

## [0.29.0-alpha.8] — 2026-11-26

An alpha: early, and it can break.

### Fixed
- Data safety: switching away from a document and back while it was still saving could show a false "Changed on disk" notice, where Reload discarded what you had typed during the save, or in rarer cases quietly show older text. WriteFlex no longer treats its own save as an outside change. The bug was in alphas 6 and 7.
- "Keep mine" and "Retry" on the changed-on-disk notice are readable again.
- Importing settings no longer turns experimental Git sync on.

### Changed
- After renaming or moving a file in Files, the keyboard stays on that file instead of typing into the document; a clashing name says so; names OneDrive and Windows cannot store (: * ? " < > |, or a trailing space or full stop) are refused with a reason.
- Escape in Folio Compare closes only the comparison.
- A Collection keeps its list when a refresh fails, with Try again; its filter menus close properly, and Escape in its search clears the text.
- Quitting starts a little sooner.

## [0.29.0-alpha.7] — 2026-11-26

An alpha: early, and it can break.

### Fixed
- WriteFlex could stop with an endless-update error when you switched tabs while it was busy, for example when opening a part from a Folio's cards.

### Changed
- Restore and Copy of an older file version act on exactly the version you saw when you opened the sheet.
- Search and Outline jumps land in the document once it is on screen, and close a Collection that was covering it.
- When a refresh fails, the Versions panel, the Board and the Folio Versions timeline keep your place, your selection and anything you were typing, and offer Retry.
- The Files list puts the keyboard on the file you asked for once it appears; a moved or added Folio card gets the keyboard back; the command palette keeps its highlight on the same item as results reorder.
- A Zotero panel no longer takes the keyboard back from the command palette; a slow check of shared links no longer overwrites a change you just made.

## [0.29.0-alpha.6] — 2026-11-25

An alpha: early, and it can break.

### Changed
- Restoring an older version first checks that a readable copy of your current text is kept, in ordinary and OneDrive folders, and refuses if it cannot.
- Closing the tab of a deleted file throws away only the text you confirmed.
- A file that is briefly unreadable (OneDrive downloading it, or locked) keeps its tab and draft and offers Retry instead of looking deleted.
- Word and HTML export open for what you asked to export.
- Opening a Collection is much faster in large vaults; switching documents is a little faster.
- The Collection file list and Settings offer Try again when they cannot load; a failed list no longer looks empty.
- The Board stays on the Collection you are in; Tab stays inside the command palette.
- Decline all declines only the edits it asked about; Name Version saves for the part or Folio it was opened on; Compare shows only the current comparison.
- Open a Folio ignores out-of-date lookups; Collection lists refresh cleanly; the Folio workspace decides between Open and Start outline from one current read.
- Dragging a ReadFlex Area into a draft works straight after you draw it; a refused drop leaves no stray image or quote.
- Backup status no longer flickers to "connecting" while it retries.

## [0.29.0-alpha.5] — 2026-11-25

An alpha: early, and it can break.

### Changed
- Restoring an older version of a file says so when its history entry could not be recorded, and names the safety copy.
- The Files list and the first search are faster in large vaults, and search no longer shows out-of-date text from a file that has just changed.
- On a shared page, readers see who can see a proposed edit, and under which name, before Send; a private draft stays private.
- The Folio Comments tab always shows the Folio you are in, offers Try again, and says "Nothing is waiting" when empty.
- Open a Folio lets you type while Folios load and offers Try again if loading fails.
- After you make an idea from a Board offcut, the next shortcut reaches the Board.

## [0.29.0-alpha.4] — 2026-11-24

An alpha: early, and it can break.

### Added
- Two new typewriter sounds: Olivetti Lettera 22 and Hermes Baby (Settings › Sounds). Crisp stays the default.

### Changed
- Renaming or moving a document in a large vault reads fewer files at once.

## [0.29.0-alpha.3] — 2026-11-24

An alpha: early, and it can break.

### Added
- Folios are named by their own titles everywhere they are listed, with the folder underneath. A Folios section at the top of the sidebar lists them all.
- Open a Folio… in the command palette and the Collect menu, and Quick Open lists matching Folios first.
- All comments in this Folio: one tab with every waiting comment and suggested edit across the Folio's parts, in running order.
- Match system appearance: the editor and Settings follow your Mac's light or dark mode.
- Backup status for a Git vault: if a backup tool outside WriteFlex keeps verification records, name its settings folder in Settings › Advanced › Backup › Backup tool records, and the status bar and Sync tab say whether this folder's last upload was verified.

### Changed
- The editor and Settings keep clear of the Mac's window buttons, and toolbar controls line up.
- Renaming and moving documents and folders, Quick Open, and opening WriteFlex are faster in large vaults.
- The app runs with stricter security settings.
- Saved-locally wording no longer suggests a backup: the status bar says "Saved on this Mac (not a backup)".

### Fixed
- Quitting no longer stalls for seconds after the window closes.
- The first keyboard shortcut pressed right after launch is no longer lost.
- Moving a document keeps the relative paths in its front matter working, and repairing links after a rename no longer interrupts your typing with a changed-on-disk notice.

### Not yet
- Vault sync with Git is included but switched off by default. It is experimental and not yet proven between two Macs. The switch is in Settings › Advanced and takes effect the next time WriteFlex starts.

## [0.29.0-alpha.2] — 2026-11-21

An alpha: early, and it can break.

### Added
- Settings in one window: search preferences, change shortcuts and reset any setting. Open it with ⌘,.
- The command palette (⇧⌘P) lists commands by task, in groups with icons.
- File actions for the open document in the palette, such as Reveal in Finder, Copy Path, Rename and Move.
- New pieces in a Collection take a file name from their title once you have settled on it, following the pattern of the files beside them.
- Review changes made outside WriteFlex in groups, with a preview, and accept or reject a whole group at once.
- Three typewriter sound sets; Crisp is the default.

### Changed
- The menu bar shows the shortcuts you set in Settings.
- Writing-mode refinements: distraction-free mode hides the metadata bar, typewriter mode keeps its line on short documents, and the dark theme has a darker editor and a readable selection colour.

### Fixed
- Restoring a checkpoint no longer deletes writing added after that checkpoint. This fault was present in 0.28.0 and 0.29.0-alpha.1.
- When accepting an assistant's proposal fails part-way, WriteFlex no longer removes a file it made there if that file has changed since.
- Links survive more renames and moves: moved documents keep their own links, files moved together keep links to each other, and a rename that races a save no longer overwrites the newer text.

## [0.29.0-alpha.1] — 2026-11-16

An alpha: early, and it can break.

### Added
- Update WriteFlex in place on a Mac. Nothing downloads until you press Update; WriteFlex then checks the download and restarts into it, waiting while a restart would interrupt your work.
- Get early versions (alpha) in Settings › About.

### Changed
- The menu bar lists WriteFlex's commands, grouped by task.

## [0.28.0] — 2026-11-10

<!-- The date is set at publication. -->

Covers everything since 0.22.0, the first public release.

### Added

**Sharing and readers**
- Share a piece or whole Folio read-only through multiple named browser links, each with its own comments and limits, Copy link, and on/off.
- Set up, update and remove the sharing service inside WriteFlex; tokens are stored encrypted in the system keychain. Sharing uploads to your own Cloudflare account.
- Use a domain held on the same Cloudflare account for links; earlier service-address links keep working.
- Saves and external edits republish shared writing, images and Folio running-order changes; offline changes catch up on return, with last-success and Retry information on failure.
- The Shares list shows links across the collection, their settings, opening counts and waiting or handled comments.
- Readers select words to comment or propose an edit, keep their name in the browser, and queue comments offline.
- Reader comments and edits arrive as review cards attributed to the reader and link. Only your Accept changes prose. Limits have Clear, Raise for this share and Turn comments off.
- Private or open discussion per link; readers of an open link see one another's comments and edits.
- Sharing links, reader edits, replies and handled states work across Macs on the same Cloudflare account and synced workspace.
- Open reader pages receive discussion within about ten seconds and refresh published text while keeping the reading position.
- Named people with individual links by email: opening and comment counts, on/off, New link and Remove.
- Email invitation opens a prepared draft in your mail app and sends nothing itself.

**Reviewing**
- Review cards aligned with their passages, showing source, kind, time and unread marks, with replies, Accept, Decline, Done and More.
- A status-bar review line with counts, All / Comments / Edits, navigation, filters, bulk actions on picked cards, Held both, Send back and Save version.
- Settled today and My edits show past decisions and recorded changes, with Reopen and Return to review. Other-piece waiting lists, sidebar counts and Next piece with items waiting.
- Accept all / Decline all for the suggestions of one outside agent across the collection.
- Suggest / Work / Read only for agent behaviour, with a numbered turn strip and turn Undo.

**Folio planning**
- Cards, Table, Map, Flags, Text and Evidence views; cards group by status with drag and keyboard moves; split editing puts text beside cards.
- Edit part synopses, labels, status and priority; manage Folio labels; start unwritten parts; add cards by title.
- Select several parts and remove them from the running order and export while keeping their files, with Undo.
- Reorder cards or rows by drag or keyboard, with placement notices and Undo.
- Flag selected words as Needs citation, Rewrite, Check fact or Expand; filter, jump to or clear flags.
- Attach files, notes, archive sources and Zotero items to written or planned parts; keep quotations, insert citations, spot evidence gaps.
- Map parts, sources, notes, cards, clusters and labelled arrows; preview a path and write its order, with Undo.
- Folio Details for title, standfirst, author, date, status, audience and language.
- Front matter as a block before the chapters, kept out of contents; title pages become covers; per-part roles, Put back, Add all and Sort by chapter number.
- Section pages group the parts that follow them; optional page breaks and section contents.
- Turn back into a collection and Make Folio restore a Folio's running order.

**Versions and reviewers' files**
- Save versions of a whole Folio, including inserted files frozen for Git backup. Versions lists saved Folios and their parts.
- Changed-part dots, a status-bar count and a working-draft row compare the current Folio with its latest saved version; read old Folios read-only.
- Compare any two Folio versions, or a version and the working draft, part by part, including from the command line.
- Take one old part's text as a margin suggestion, optionally keeping today's text in the Scratchpad.
- Export a saved version to HTML or Word and mark who it was sent to.
- Send selections or paragraphs from old versions and comparisons to the Scratchpad, with Open in that version.
- Import a reviewer's returned Word file as an incoming version; tracked changes, or a comparison with the sent text, become named suggestions.
- Decide lists the suggested changes and the added, moved and removed parts of a returned file, tracks your decisions and offers a version when you finish.
- Side-by-side sent, reviewer and current paragraphs with Use theirs, Keep mine and Edit by hand.
- Versions of inserted CSV, image and HTML-widget files: save, compare, restore, or save a separate copy.

**Scratchpad and reuse**
- The Scratchpad keeps exact Markdown selections or heading sections; float, dock, collapse, group, search, preview, mark done, colour, reject and restore.
- Insert a copy and Put back, following editor Undo and Redo.
- Browse pictures, SVG, tables and widgets used in a document or Folio, with Show in document and Add to Scratchpad.
- Browse Folio sources and evidence, Zotero and archive candidates; insert a quote with citation, cite, link or attach to a part.
- Compare two to four candidates side by side.
- Optional TalkWeaver vaults and SlideWell search, each off by default.
- Capture selected or clipboard text to research files with `scout capture`.
- A record-browser widget; widget folders for standalone documents; support for copying and syncing outside files.
- Filter the Reading Room Shelf by Zotero collection.

**Backup, sync and history**
- GitHub sign-in and automatic per-vault Git backup, with destination and scope confirmed first. Experimental: not yet proven with a real GitHub account from the installed app.
- OneDrive writes enter local recovery before they sync; Versions, Compare and Restore include text held only on this Mac.
- Reconcile proven sync copies: both texts are kept, identical or superseded copies are set aside recoverably, and non-overlapping edits merge.
- Merge compares your text and the disk text with their shared original and offers Keep mine, Take disk or Keep both.

**Finding, details and agents**
- Make a vault: previewed structure and status mapping, writing-only and title views, ordered pins, vault switching and palette actions.
- Collection page search, filtering and bulk actions.
- Document metadata with labelled fields, workspace suggestions, tag chips and protected system fields; Edit as Markup remains.
- External agents read and propose through `writeflex`; suggestions arrive for review. Folio context includes synopsis, labels, priority, status, evidence and flags.
- Folio agent instructions written to AGENTS.md and CLAUDE.md, separately or together.
- Install the WriteFlex skill and command for Claude Code, Codex, Gemini CLI or Antigravity agents you choose; `writeflex agent status|install|remove --agent <id>`.
- Diary glance in the rail with today's words, day number and fourteen days of activity; saved queries across workspaces with project, date and word filters.
- Check for Updates in the menu, palette and Settings; What's new ships with the app.
- Quick-open matches titles and filenames loosely, includes and marks hidden files; sidebar filter field.

**Export**
- Contents depth per piece or Folio, with presets and All levels.
- Export detects a Folio export order that differs from its running order; Make export follow the running order repairs it, and Export anyway keeps it.
- Exported pages have a Contents button on phones that closes on heading selection or Escape.
- Fix a title and leading-heading disagreement in either direction, for one piece or a Folio, with Undo.

### Changed

- Versions, Agent and Research share one Right Sidebar, which starts closed once after updating and then remembers your choice. Agent notes live in Agent; Archive is a Research scope. Labels use vault, Left Sidebar and Right Sidebar.
- Track my changes is one on/off toggle replacing the Drafting and Reviewing mode names. Review names the margin; proposals use Accept / Decline.
- Notes are called Comments throughout the app and the reader page. Existing comments and links stay readable.
- The Review tab, dock review area and bar above the text are replaced by margin and status-bar controls. Earlier margin-position choices reset to Margin; Inline replaces Under.
- Plan is renamed Folio outline. Folios open into text, Manage Folio holds the planning views, and the separate Folio page and Board route are gone. Earlier outline views are called Table.
- The Left Sidebar has one Outline tree; Folio parts and unwritten parts are named consistently, and Contents counts written parts.
- Delete moves Folio parts to the Folio bin with Undo; Restore recovers them, and Show bin in Finder leaves permanent emptying to you.
- One Folio per project; creating a nested or parent Folio is refused.
- Focus and readability separates text effects from the Line focus and Ruler overlays, allowing one of each.
- Renaming or moving a shared piece keeps its links; moving it to Trash ends them and removes its published copy. External deletion pauses publishing as Piece not found.
- Anyone with the link can be disabled so that only personal links work; it starts on for new and existing links.
- Shared Folios show cover metadata, nested collapsible contents, reading position, a phone Contents control and right-column comments. Existing pages adopt the layout after you update the service and publish again.
- The reader proposal box says Edit selected text here and its comparison says Preview of changes.
- The collection lock between synced Macs is removed; two Macs can open and save the same synced folder, with conflict checks, history and local undo kept.
- History defaults to retention forever, which uses more disk until you change it.
- Scratchpad's status-bar chip counts candidates and opens a closed sidebar; expanded, it docks in the Right Sidebar unless you choose Float.
- The Reading Room sends highlights, colours, comments and deletions to open Zotero through WriteFlex for Zotero instead of writing Zotero's library directly. Install the bundled plugin and close PDFs in Zotero first.
- Start lists vaults in their own rows with location, counts and last opening; Dashboard groups folders before files.
- Sidebar file search lists ranked matches with folders and takes `fo:`, `fi:`, `met:` and `da:` filters; Escape restores the previous tree.
- Compact title-bar icons, one-row sidebar headers, one Manage Folio bar and status-bar notices leave more room for writing. Below 1260 pixels the sidebars take turns. Favourites is merged into Pinned.
- Main-area modes use Back and Escape. One in-app confirmation card replaces browser and system prompts; Restore confirms; Settings Reset offers Undo.
- Menus consistently show Settings, Export, Share and themes, with Help last.
- HTML and Word titles, covers, browser titles and suggested filenames use the declared title or Folio Details first. Front matter stays out of contents and the title appears once. Output filenames and headings may differ from earlier exports.
- Exported HTML now contains one small script for the phone Contents menu; contents links also work without JavaScript.
- Opening large folders, typing in long documents, autosave and Folio operations are faster. In recorded tests, opening a 3,934-file folder went from 7.8 to 2.5 seconds and visible keystroke latency in a 20,000-line document from about 1.1 to 0.09 seconds. These are specific tests, not general figures.
- Electron updated to 43.8.6; patched bundled dependencies include the agent runtime's HTTP and discovery libraries.

### Fixed

- Wide tables scroll inside their boxes on phones; Cloudflare setup names the cause of a connection failure, and an unconfirmed custom address says Address not attached with a working Try again.
- Metadata changes apply only if the complete original metadata still matches; unrelated body edits do not block them.
- Surrounding words locate an edit when the same words occur more than once. An Accept that cannot be placed stays waiting rather than recording Declined; a failed Decline reports why.
- Outside suggestions and counts stay with the correct document or Folio; empty margins no longer squeeze prose because work is waiting elsewhere; More menus open left; passage outlines are lighter.
- File links survive title edits and renames; older Folios link unambiguous parts once on opening, with Undo. Missing or ambiguous parts stay visible with Locate file and Link to a file.
- Parts outside a content subfolder still appear in order; missing parts keep their entries and do not block reordering. Other files open their own text without changing the selected part.
- Folio refreshes keep evidence forms, notes, Map and current text; dragging keeps the grabbed part, waits through refreshes and cancels safely.
- Nested folders offer breadcrumbs, Up a level and Return to Folio. Broken outlines open as editable text, and an existing Folio never gets a second Index Note.
- History follows moves and renames, including case-only renames; ambiguous history is held for Attach here.
- Backup restoration checks the recorded file identity and asks when it is missing or different. History of a moved vault can confirm exact earlier locations on this Mac, followed by a separate preview and Turn on; the original history is unchanged.
- Ambiguous moved-file history can be reattached from the command line or by an agent only after you approve the exact move list; orphan backup records move into `.writeflex/` without deletion.
- Sync-created copies of version, change and Bridle journals and Folio completion records stay readable; late saves and closed-window flushes keep their own recovery.
- Saving, recovery, proposal acceptance, renames and planning operations refuse to overwrite content changed on disk; failed multi-file operations roll back only their own writes and report files that changed meanwhile.
- Vault switches wait for saves and the new window, time out safely, and closing records pending edits across documents.
- Put back Undo and Redo restore text and placement without replaying a spent suggestion or creating a false disk conflict.
- Nested document pictures resolve beside their file.
- The Reading Room's library-wide list survives initial draft binding.
- Word and HTML use the same Folio parts and order, including content subfolders; Export defaults to the whole Folio. Contents indent each heading level and nest chapter continuations as the Outline does.
- Leading part titles do not repeat in the running order, headings are recognised at any level without a duplicate proposal, moving a part keeps its nested notes and code, and captured links update immediately.
- Sidebar drags reserve at least 55% for the editor and narrow the left side only as far as needed; a late update cannot reopen a sidebar you closed; overlays collapse only over the caret.
- Settings opens at the top, metadata has more editing space, the archive footer wraps, and status controls hide whole, leave the keyboard focus order and remeasure when neighbours change width. Renamed commands still resolve in saved shortcut history.
- Command-[ and Command-] toggle the left and right sidebars consistently in Folio management and editing; widgets respect Command-W and Command-Q, and Escape ends engagement.
- Viewing an earlier version and one harmless drawn-object layout notice no longer show Something broke; real errors still reach recovery. New-file and sidebar row controls stay reachable in narrow windows.

## [0.26.0] — 2026-10-21

### Added

- **Sharing by link.** You can share a piece or a Folio read-only with anyone who has a browser. The Sharing page lists a piece's links, each with its own name, address and limits, and lets you copy a link or turn it off and on again at the same address; a Folio link shows the parts in running order with a contents list. The Shares list one level up shows every link in the collection, with when it was made, how many times it was opened and how many comments are waiting.
- **Set up sharing from inside WriteFlex.** Paste a Cloudflare token, pick the account and press Set up sharing. WriteFlex stores the token encrypted in the system keychain and installs the sharing service on your own Cloudflare account. Settings › Sharing offers Update for an older service and Remove sharing, which deletes the service and everything in it from your account.
- **Shared pages follow the piece.** Each save reaches the reader page within a few seconds, and renaming or moving the piece keeps its links. Moving it to Trash ends them and removes the published copy. A piece deleted outside the app is marked "Piece not found" and nothing is removed.
- **Your own address for links.** If you hold a domain on the same Cloudflare account, you can pick it and type a name in front of it, such as `drafts`. Links sent on the earlier address still open.
- **Readers can comment and propose edits.** On the reader page a reader selects words and chooses Comment or Propose edit; the reader's name is kept in that browser, and a comment written offline is sent when the reader reconnects. Readers see only their own comments.
- **Readers' comments arrive in the review margin.** Each comment and proposed edit is a card with the reader's name and the link's name. Only your Accept changes a piece, and it changes exactly the proposed words; an edit on text that has since changed cannot be accepted. Your outcome (Accepted, Declined, Done or Could not be applied) and any reply are shown to the reader the next time the page loads.
- **Review changes beside the text.** Each waiting change is a quiet card level with its words, joined to them by a leader line. The words are highlighted in the text (violet for edits, amber for comments) with the card's number. Pointing at a card shows Accept and Decline, or Done and Reply; focusing it shows the thread and more actions. The Review tab and the Review bar above the text are gone.
- **A review line in the status bar.** When something is waiting, the status bar shows the count, All / Comments / Edits, and previous and next arrows. The count menu holds bulk actions (Accept all edits, Mark all comments done, Decline all, Send back to the agent) that act only on the items shown or picked, and Decline all asks first. Settled today and My edits show what you have already settled or edited, and a list shows other pieces with items waiting (⌃⌥⌘G goes to the next one).
- **Margin or Inline.** The cards sit in the margin whenever at least 400 pixels are left for the text, and move under their paragraphs otherwise. A Margin | Inline switch (⇧⌥⌘V) sits next to All / Comments / Edits, and the reader page has the same switch.
- **Agents can propose changes from the command line.** Claude Code, Codex or another agent can read the collection with `writeflex` and propose changes, which arrive in the margin as cards. With WriteFlex closed the command line can write directly, with undo.
- **Agent instructions for every Folio.** Each Folio gets an AGENTS.md and a CLAUDE.md that tell any agent in the folder how the Folio works; an AGENTS.md you already had keeps your text and gains a WriteFlex section. A pill beside Open Folio writes either file or both, and the same three writes are palette commands.
- **Vaults.** Make this folder a vault… previews what WriteFlex found and what it will hide, then writes one file, `.writeflex/vault.json`, in the folder. In a vault the sidebar can show only your writing and each work by its title, folders and documents can be pinned in an order you can drag, and the name at the top of the sidebar switches between vaults and recent folders. The start screen lists each vault in its own row with its name, location, number of works, number in progress and when you last opened it.
- **Open Folio.** Clicking a Folio in the file list shows its page with an Open Folio button (⌘↩) that opens the first part with the Folio outline in the sidebar. The page has the running order in the main column and the Details card, the selected part's settings and the front matter in a side rail. Files in the Folio's folder that are not in the running order are listed under Not in the outline, with Put back.
- **A Details card for a Folio.** One card holds the Folio's title, standfirst, author, date, status, audience and language, saved in the Index Note's header. Status, Date, Author, Audience and Language are picked from lists (Date from a calendar), and the exported cover shows what you picked.
- **Front matter, and a title page that is the cover.** A part is front matter when its running-order line is tagged `#front-matter` or the manifest gives it that role. Front matter comes first, is never listed in the contents, and a Folio's title page becomes the HTML export's cover.
- **The sidebar Outline shows a Folio's headings across files.** Outline → Folio lists every part's headings as one flow, with a dashed line naming each file where it starts. A part that opens one heading level deeper than most parts is listed under the chapter before it, and the HTML contents uses the same tree.
- **Fix a title that disagrees with its heading in one click.** When a document starts with a heading and its `title:` differs from that heading, the warning offers "Use heading as title" and "Use title as heading", for one part or for every part at once; Undo takes each back. A heading further down the document is never compared or changed: if the document does not start with a heading, Use title as heading adds the title as a `#` heading at the very top. A part whose first line is a first-level heading takes it as its title, and a part without one gets a proposed heading to accept.
- **Contents depth in the Export sheet.** Choose how many heading levels the HTML contents lists, from Level 1 only to All levels. WriteFlex remembers the choice for each Folio or document in its header.
- **Chapter order, Add all and Sort by chapter number.** Files are ordered by the number anywhere in the file name, so `chapter-2` comes before `chapter-10`. In the Folio outline, Add all from this folder adds every file not yet in the running order in one undoable step, and Sort by chapter number reorders the running order by those numbers.
- **Capture to research…** Files a title, kind, optional prompt and body (your selection or the clipboard) as its own file in the `research/` folder beside the piece, through the `scout capture` tool, and indexes it for search. Needs `scout` installed.
- **Merge when a file changes on disk.** When a file you are editing changes on disk, Merge shows your version and the disk version against the one they both began from. What does not overlap is combined on its own; each place where both changed is a card with Keep mine, Take disk or Keep both. Both versions are kept in History first, and Cancel writes nothing.
- **A collection page.** A collection's page lists its pieces with search and filters, and lets you change several pieces at once.
- **A document metadata panel.** Labelled fields, suggestions from the workspace, tag chips and protected system fields replace the key/value form. Keys WriteFlex does not know, such as those from imported pieces, are always kept and shown as ordinary fields; editing one field never changes another. Edit as Markup is still available, and edits keep comments, unknown values and body text.
- **More from widgets.** There is a standard record browser widget for the records of a document or folder. A widget in a single document gets its own folder and the document moves into it, and a file from outside the Folio can be brought in as a copy or kept in sync. One undo takes each step back.
- **Focus and readability.** The Focus picker has two columns, one for text readability (fade other paragraphs, highlight sentence, segment focus, sentence breakup, anchored reading) and one for overlays (Line focus and Ruler). One choice from each column can be on at once.

### Changed

- **The Plan is called the Folio outline, and Notes are called Comments.** The names change in buttons, menus, messages, the Guide and the shortcut sheet; shortcuts, saved files and existing comments are unchanged.
- **Exports use the declared title.** HTML and Word exports of a Folio or a piece take their title from the declared title, then the first heading, then "Untitled", for the browser title, masthead, contents and suggested file name. A Folio's HTML contents lists chapters as the top rows, with front matter left out.
- **Big folders open faster and typing keeps up.** On a copy of a 3,934-file folder, opening took 2.5 s instead of 7.8 s. In a 20,000-line document a keystroke shows in about 0.09 s instead of 1.1 s, and a save no longer re-lists the folder.

### Fixed

- **WriteFlex writes only over the version of a file it read.** Before, ordinary saves, error recovery, accepting or redoing a suggestion, renaming and several other steps could write over a file another program had changed on disk. Now nothing is written in that case, and the notice above the text offers Reload or Keep mine. A step that changes several files and fails partway puts back only the files WriteFlex wrote.
- **Accepting an edit applies it in the right place.** An edit whose old words occur twice in the piece is placed by the words around it. If the place cannot be found, the item stays waiting with a message, instead of being recorded as declined.
- **"Something broke" no longer appears for two harmless causes.** Showing an earlier version that was shorter than the current text, and opening a page with drawn objects, could each put up the crash screen.
- **Tables fit a phone screen on the reader page.** A wide table scrolls inside its own box instead of pushing the page sideways.
- **Sharing set-up reports problems accurately.** When Cloudflare could not be reached, the details now name the cause in one word. If attaching your own address timed out, Settings › Sharing says "Address not attached" and Try again finishes the job.
- **Folio exports and the Folio page.** Word export of a Folio contains the Folio's parts, in the same order as HTML. Inside a Folio the Export sheet opens on the whole Folio. The Folio title appears once in an HTML export. The Folio page no longer offers to start an outline for a Folio that exists, and WriteFlex never creates a second Index Note.
- **Smaller fixes.** The New file (+) button is no longer cut off in a narrow window, and a decline that cannot be applied now says so. A link turns into a normal link as soon as Capture creates its note. Settings › About shows the current release notes. Esc ends a widget's engagement.

### Known issues

- A reader's answer to your reply on a shared page does not appear in the thread yet.
- Pages shared before the current sharing-service build keep the old table layout until the piece is saved again.
- A piece shared from one Mac shows as not shared on another Mac.
- A different file put in place of a shared piece under the same name is treated as the same piece.
- Undoing an agent's turn can replace an edit you saved after that turn.
- Repairing links after a rename writes without checking whether the linking files changed on disk.

## [0.22.0] — 2026-10-14

### Changed

- Line focus and the Ruler can follow the typewriter line, with or without Typewriter mode enabled.

### Known issue

- Saving over a file changed outside the app remains possible through some error-recovery and concurrent-change paths. Keep a separate backup of important writing.
