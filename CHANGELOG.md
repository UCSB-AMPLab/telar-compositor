# Changelog

## v1.6.0-beta (2026-12-30)

You can apply to teach with Telar from your account page, and staff codes now give access to one course only.

### Added

- **Apply for instructor access** — Instructor access lets you create courses: you share a collection of objects with your students, and each group builds its own site from it. Until now you asked for it with a form on telar.org. You can now apply from your account page, under "Teach with Telar", see there whether your application was approved, and withdraw it while it waits. The form on telar.org still works.

### Changes

- **Staff codes** — When you entered a course's staff code, you could also create courses of your own from then on. A staff code now gives you access to that course only. If you entered one before this release, you can still create courses.
- **Deleted sites** — Until now, when you deleted a site from the Compositor, a copy of its drafts stayed in the system used for real-time editing. That copy is now deleted with the site.
- **Terms of service and privacy policy** — We now explain what the Compositor stores about your account and your activity, who can see it, and when we can suspend an account. If you have questions about your data, write to us at hello@telar.org.

### Fixes

- **Settings changed as the page opens** — If you changed a switch, a list, or the theme in Site settings just as it appeared, your choice could be undone. Now it stays.

### Data layer

- New tables for applications, for administrators' actions, and for statistics, and new columns on the users table. If you host your own Compositor, set the first administrator in the database, as the README explains. After this update, you can't go back to an earlier version.

## v1.5.8-beta (2026-12-26)

Fewer database requests when you open a page and when your changes are saved, and fixes to changes made while a site is loading, to connecting a site, and to removing objects.

### Changes

- **More people working at the same time** — Each time you opened a page, and each time your changes were saved, the Compositor sent its database many separate requests. This limited how many people could work at the same time, for example in a workshop. Now it sends far fewer in both cases.

### Fixes

- **Changes made while your site is loading** — If you changed something right after opening a page, before the Compositor had finished loading your site, your change could be undone the next time the site was saved. This could happen in Site settings, on Home and Pages, in the story editor, and with the "Featured on landing page" switch on an object's page. Now you can use these controls only once your site has loaded, and "Loading your site…" appears in the meantime.
- **Settings when you connect a site** — If you chose "Edit Config First" while connecting a site and then "Save & Continue", your settings were saved, but you stayed on the same screen. Now you go on to the next step.
- **Objects you remove before publishing** — If you uploaded an object and then removed it from the Compositor before your next publish, the removal wasn't listed on the Publish page. If you had made no other change, the page said "Everything is up to date" and you couldn't publish, so the object stayed on your site. Now the removal is listed and you can publish it. An object you removed this way before this release leaves your site the next time you publish another change.
- **Pages with no title** — While a site had a page with no title, the Compositor couldn't save changes to its database. Your changes were kept, and they were saved once the page had a title or was deleted. Now they are saved right away. You still need to give the page a title before you publish.
- **Importing pages on Home and Pages** — While your site was loading, the Compositor could offer to import pages that you already had. Now it waits until your site has loaded.
- **Unpublished changes on a site left open** — On a published site that someone left open, the site settings could be counted as an unpublished change when nobody had edited them. Now they are counted only when a setting changes.

### Data layer

- New indexes on the tables for members, site settings, and the home page, and an unused, empty column removed from the users table. If you host your own Compositor, you can't go back to a version earlier than v1.5.0-beta after this update.

## v1.5.7-beta (2026-12-01)

Fixes to the welcome message on your home page, to the message shown when a build fails, and to importing home pages.

### Fixes

- **Your welcome message on the home page** — When you wrote your own welcome message on Home and Pages, Telar's default welcome message still appeared above yours on your published site, and you couldn't remove it in the Compositor. Now your message appears on the site in place of the default one. If you leave the field empty, the default message appears, as the editor indicates. On a site published before this release, your message appears without the default one the next time you publish. If the Publish page shows "Everything is up to date", edit your welcome message, then publish.
- **Which build step failed** — When your site's build failed, the Publish page showed only "Something went wrong while building your site." Now the page shows the step where the build failed, whether the problem is likely in your content, and what you can do.
- **Home pages with Windows line endings** — When you imported a site whose home page was saved with Windows line endings, the Compositor left out the page's section headings and welcome message. The Compositor now reads them.

## v1.5.6-beta (2026-11-01)

Fixes to upgrades from the Compositor, to the first publish of an imported site, and to the site menu.

### Fixes

- **Your own files deleted in an upgrade** — When you upgraded Telar from the Compositor, files you had added inside folders that also contain Telar's files were deleted, such as your images in `assets/images/` or a theme in `_data/themes/`. Now only files that were part of your site's previous Telar release are deleted. If that release can't be identified, nothing is deleted.
- **The first publish of an imported site** — In its commit message, every story, object, page and glossary term appeared as added, although they were already in your repository. Now only what you changed in the Compositor since the import appears there. For sites imported before this release, everything still appears as added in the first publish's commit message.
- **Home in the site menu** — With Home shown in the navigation bar on Home and Pages, it was still left out of the published menu. The menu is now published as you see it in the Compositor. On a site published before this release, the menu appears once as a change on the Publish page, so you can publish the Home item.

### Data layer

- Projects have a new column for what was read at import, which is compared with the site at its first publish. The change is backwards-compatible.

## v1.5.5-beta (2026-10-16)

A redesigned check against GitHub, fields that show they can be edited and protect what they change, and messages that say what actually happened.

### Changes made on GitHub

- **One review for changes made on GitHub** — When someone edits your site directly on GitHub, the status at the top of the page says so, and one review lists each change with its own choice: keep GitHub's version or the Compositor's. A change made only on GitHub starts on GitHub's version; a change made in both places waits for you to choose. The review opens over the page you are on, from the status, the Publish page or the Upgrade Telar page.
- **Three states instead of one** — "Changes on GitHub" appears only when a commit since your last publish changes something the Compositor keeps. A site not yet published from the Compositor says so, and a check that could not be made, for example while GitHub is limiting requests, says that instead of claiming changes.
- **Everything in one place** — Files the Compositor could not read, images added on GitHub with no object, and stories or terms deleted on GitHub all appear in the same review as items to decide. The Objects page no longer has a sync of its own.
- **Collaborators and instructors** see the state and who chooses, without controls they cannot use.
- **An imported site's first publish** reviews the edits made on GitHub since the import instead of overwriting them.
- **An About page in two languages** — When a site holds both about.md and acerca.md, the Publish page asks which one to keep.

### Editing

- **Fields that look editable** — Page titles, glossary term titles, and the title, subtitle and byline on a story's title card show that they can be edited before you hover over them.
- **IDs and addresses that ask first** — Story and term IDs, page addresses, and the Site URL and Base URL are locked until you choose Change. Typing is limited to the characters the site can use, the consequence is stated, and nothing changes until you confirm. A page address the site already uses for something else is refused.
- **Story settings** open in a panel beside the stage.
- **A new object's ID** is shown before you upload, and the ID you see is the one it keeps.
- **Your About page** — While your site's About page still has the text every new Telar site starts with, the Publish page suggests making it your own, with a link that opens the page in the editor. It does not stop you publishing, and it goes away once you change the text.

### Fixes

- **Sites whose project sheet has no story_id column** — Importing such a site dropped its stories, and its first publish then took them off the live site. Stories are now read by their order number, as Telar reads them.
- **Stories marked Draft** — When a publish would take stories off your live site, the Publish page now names them.
- **The glossary definition of "telar"** — Telar shipped the definition of the term `telar` in English and Spanish, one after the other. When you upgrade Telar from the Compositor and that definition is unchanged, only the paragraph in your site's language is kept, on GitHub and in the Compositor. If someone edits it while the upgrade is running, their version is kept.
- **Checks that missed your latest edits** — Choosing Check again on the Publish page now takes in what you last wrote in the editor. If that could not be saved first, the page says so.
- **Messages that claimed what had not been checked** — The Publish page lists only the checks it ran; the Upgrade Telar page says what an upgrade can change and how its build ended, and no longer tells a site already on the latest release that it was just upgraded; onboarding no longer finishes when it could not check your settings; and the object delete dialog says what each choice does.
- **Sites never published from the Compositor** — The unpublished-changes window, opened from the status at the top of the page, now says the site hasn't been published from the Compositor yet, instead of showing a dash where the date would be.
- **Checking an object's IIIF manifest** — On the Objects page, the line under a newly added IIIF object says whether its manifest loaded. If it couldn't be loaded, or what loaded isn't a manifest, it tells you to open the object and check its Source URL.
- **Site settings in a `_config.yml` with values over several lines** — When a setting such as the site description ran over several lines in `_config.yml`, the Publish page refused to publish and said the file couldn't be read. Site settings are now saved into such files.
- **A `_config.yml` the Compositor can't edit** — The Publish page no longer sends you to fix `_config.yml` on GitHub. It offers to rewrite the file from the Telar template, and shows what the rewrite keeps, changes and removes before you accept it.
- **Changes on GitHub to a setting over several lines** — The review of changes made on GitHub read such a setting as its first line only, and offered to replace yours with it. It now reads the whole setting.
- **Addresses with no page** — An address that matches no page, such as an old link, now shows "Page not found" with a link to Start instead of the crash screen.
- **"Nothing to sync"** — When the check against GitHub finds nothing to apply, the message no longer says the commits only touched README, /docs or LICENSE.

## v1.5.4-beta (2026-10-11)

Faster page loads, and two fixes to upgrading Telar on a site.

### Fixes

- **Pages load faster with several sites** — Every page read the full content of each of your sites from the database, though none of it was shown. Pages now read only what they display, which matters most for people with several sites or large ones.
- **An upgrade that stops with an error** — If preparing an upgrade stopped with an unexpected error, publishing, uploading objects and upgrading stayed blocked on the site for up to five minutes. They are now available again at once.
- **A site with no recorded Telar version** — The upgrade page treated a site whose Telar version the Compositor had no record of as up to date. It now reads the version from the site's files and offers the upgrade when one is due.

## v1.5.3-beta (2026-10-10)

Fixes to upgrading Telar on a site, and to opening Start after importing one.

### Fixes

- **Upgrading goes straight through** — Once an upgrade is prepared, the Compositor sends it to GitHub at once, instead of stopping at a confirmation screen that could appear empty. If the connection is lost while the upgrade is being prepared or sent, the page says whether your site was changed and what to do, where before it could fail with an error.
- **When the build after an upgrade fails** — The page now says that your site's files are on the new Telar version and which step of the build stopped, and that running the build again doesn't repeat the upgrade. If GitHub Pages is turned off for the repository, the page says so and offers a button that turns it on and runs the build again.
- **Telar's development files on their own card** — Sites made from the template carry Telar's automated tests and copies of its upgrade tools. An upgrade that removes them now lists them on a separate card that explains what they are, instead of among the files to remove. JavaScript files are counted as site scripts rather than stylesheets.
- **Trying an upgrade again right away** — Leaving the upgrade page while an upgrade was being prepared blocked a new attempt for up to five minutes, with a message that blamed another operation. A new attempt now replaces your own unfinished one. If your earlier upgrade is still being saved to GitHub, the page says so and when to try again.
- **A site reverted on GitHub** — When a site's files are put back to an earlier Telar version on GitHub, the Compositor now records that version and the upgrade page offers the latest one, instead of treating the site as up to date.
- **Start after importing a site** — Start could take up to 16 seconds to open after importing a site, because the page was loading data it never shows. It now opens promptly, and the button that leads to it after an import shows that it's working.

## v1.5.2-beta (2026-10-07)

Fixes on Start, after setting up a site, and in the story editor.

### Fixes

- **A new site opens on Start** — After creating or importing a site, the setup's last screen now leads to Start, which walks a new site through its first steps, instead of Site settings. A site that needs an upgrade first also leads to Start once the upgrade is done, and someone whose sites are all set up and who opens the setup again is taken to Start rather than Objects.
- **Work together on Start** — A site's convenor now finds a Work together card on Start with a large button for inviting collaborators, in place of the small button at the top of the page. On a shared site, a second card links to the contribution record, where everyone on the project can see what each person has added and written.
- **Guides in the story editor** — The labels that explained the frame, the text limit and the area a visitor sees are now small tags on the step's image, each opening a short explanation when pressed. The Show guides button hides them along with the frame. The frame's explanation opens by itself the first time someone opens the editor, and on a phone an explanation with no room beside its tag opens under the top bar.

## v1.5.1-beta (2026-10-06)

Fixes on the glossary page.

### Fixes

- **Glossary kinds in the interface language** — On a site whose language differs from the interface's, the glossary page named the standard kinds by the site's labels, so an English interface on a Spanish site listed "Palabra clave" among English controls. The kind picker, the term list and the "Kinds of glossary term" window now name the standard kinds in the interface language, and the preview still shows the label the site's visitors see. A site's own kinds keep the label its configuration gives them.
- **New term button** — The button showed the + sign twice.
- **Term filter** — With one term in the glossary, the filter now reads "Filter 1 term…".
- **Editor and preview side by side** — The term editor and the reader preview now share the page evenly, and the preview fills its half, so a definition with headings, lists or images can be read in full as the site will show it.

## v1.5.0-beta (2026-10-04)

The teaching release: course projects with join codes and shared object collections, a per-contributor record of group work, and publishing opened to every member of a group. The story editor is rebuilt around a stage that shows each step as a visitor will see it. Edits made on GitHub are now read back before a publish instead of being overwritten, and a large set of fixes stops authored content from being lost between the Compositor and the published site.

### New features

- **Course projects** — A convenor can mark a project as a course and share its objects with every group site that joins it. Students join with a reusable join code, either while creating a site or later from Site settings; course objects are tagged in each site's objects list and cannot be deleted there. The Course tab lists the sites in the course and manages its join codes. Please contact us if you are an instructor and would like to try this feature.

- **Instructors and staff codes** — Courses have an Instructor role, shown with its own badge and left out of member counts. A convenor can issue a staff code, which a co-instructor or teaching assistant redeems under "Join a course as staff" on the account page; they are then added to every group site in the course, including sites that join later. Removing a staff member from the course removes them from every group site at once. When a site leaves the course, the course's staff are removed from that site's team.

- **Every member can publish, upload and upgrade** — Publishing, uploading objects and upgrading the site are no longer limited to the convenor: collaborators and instructors can do all three. Commits are made by the Compositor's GitHub App, with the publisher named in the commit message. Thanks UCSB INT 138LA students for your feedback!

- **Repository access held by GitHub** — The Compositor now adds each new member as a collaborator on the site's GitHub repository. GitHub requires the person to accept an invitation; it appears in the site-status pill and when they open the project, and they can accept it there without going to GitHub. The "Repository access" page shows convenors each member's state (access, invitation pending, invitation lapsed, none) and lets them reissue an invitation or withdraw access. Removing a member withdraws the access the Compositor gave. Members who joined before this release are not added automatically.

- **Contribution record** — Each project has a record of who made and wrote what: items added, items written in, words written, and time spent in the Compositor, with the idle threshold stated beside it. Cataloguing objects counts as its own row. Every measure says what it does not capture, nothing is ranked or totalled, and everyone with access to the project can see it, in its own view and in the collaboration sidebar. It can be downloaded as a CSV, one row per person with a column for each measure; anyone with access to the project can download it. Authorship for content written before this release is recovered where the collaborative document still holds it and shown as unknown where it does not.

- **The story editor shows the step as published** — The image viewer now fills the editor, and the step card, layer panels and controls sit over it as they do on the site from Telar 1.8.0: beside, below or over the object depending on the window, with video and audio steps laid out as the site lays them out. Title and section cards appear on the stage, a dashed line marks where the published card cuts the text, and the question, answer and layer-button label are edited in place, with pencil buttons beside each. Steps can be reordered from the keyboard. Capture now measures framing against the image and the region beside the card, so a captured view replays where the author left it; the capture viewer can no longer be rotated or mirrored, since a step records neither, and a click on the image no longer zooms.

- **Layer panels preview as the site renders them** — Accordions, tabs, carousels, bibliographies, footnotes and KaTeX maths preview as the site will publish them, and the step answer renders through the same rules. Glossary callouts can be inserted from the Widget menu and preview as the site places them.

- **Footnote button** — The layer panel toolbar has a Footnote button. It inserts the reference at the cursor and the note where the site will read it, and says so when the cursor is somewhere a note cannot go.

- **Answer length measured in lines** — An answer may have up to 18 lines and five paragraphs, counting 53 characters to a line and two lines for each paragraph break. The editor shows the count as you write, answers over 15 lines publish in slightly smaller type, and a publish is blocked for an answer the site would cut, with a pointer to the layer panels for the detail.

- **Change a story's or an object's ID** — "Change ID" renames a story (its files, its row in the project sheet and its steps together) or an object (its files and every step that uses it). The editor still opens a story from an address that uses an earlier ID.

- **Custom object fields** — Custom columns in `objects.csv` are shown and edited on the object page, in the sheet's column order. Two people editing different custom fields of the same object no longer lose one of the edits. A publish blocked by a column the framework refuses offers to remove that column from the story, from every object or from every glossary term.

- **Glossary kinds** — Each glossary entry has a kind, chosen from the standard kinds and the site's own, beside the entry title and as a column in the entry list; the preview shows the kind above the title. "Edit kinds" on the Glossary page adds and removes the site's own kinds, published to `_config.yml`.

- **More object formats** — Audio files (MP3, OGG, M4A), PDF and WEBP can be uploaded. The upload dialog says "file" for what is picked from your disk and lists the accepted formats, and shows a placeholder rather than a preview for formats a browser cannot display.

- **Page chooser for multi-page objects** — Picking a multi-page object for a step opens a chooser with page thumbnails and a page-number box, and a Change button in the bar reopens it. A new step starts from the previous one.

- **Imports from any default branch** — Importing a repository whose default branch is not `main` now offers to rename it, or to make an existing `main` the default, instead of sending you to GitHub. An import the GitHub App cannot reach returns you to the connect step with your choices kept.

- **Colliding columns resolved in the Compositor** — When two columns Telar reads as one each hold values, the upgrade, sync, first import and story restore let you choose which to keep, and commit the choice so the site's next build passes. Sheets named in Spanish (`proyecto`, `objetos`, `glosario`) are read as the site reads them.

- **Build workflow repair** — The publish warning about an out-of-date build workflow now has an "Update the build workflow" button.

- **Restoring a project whose saving has stopped** — If the Compositor stops saving a project's changes, the site-status pill says so and why, and the convenor can restore it from the last save.

- **Bug reports carry the site** — The bug reporter records the repository, the site's Telar version, recent commits made outside the Compositor and the last failed publish, and asks what changed recently. Server error messages are never attached, since the issue is public.

### Fixes

- **Edits made on GitHub are read, not overwritten** — The sync and publish checks now read step CSVs, layer files and page files, not only the sheets. A story or page changed on GitHub is listed with a choice of version, and a publish no longer replaces a file the Compositor has not read. Object order in `objects.csv`, and object rows changed on GitHub, are carried in the same way.

- **Files keep their own layout** — Publishing keeps each CSV's column order, header spelling, comment and instruction rows, and custom columns, including empty ones and custom columns in `project.csv`. A page keeps its whole front matter, with only the title edited. An imported story keeps the order of its steps and layers.

- **A failed read is never taken for a missing file** — The import, sync, restore and publish now refuse with the file named when GitHub cannot be read, instead of treating the file as absent and offering every row as removed. Files over 1 MB can be read, and a file that is not valid UTF-8 is named with how to repair it.

- **Objects work finishes on the server** — Uploaded objects are registered as soon as their commit lands, not when the uploader's tab sees the build finish, and a publish finishes any objects work still owed before reading. An object counts as ready only once its tiles exist on the deployed site. Deleted objects no longer return, and deleting an object removes every row carrying its ID and its files.

- **One language per site** — A site is in one language, so the Compositor keeps one file per page. A new site starts without the template's other-language page files, and an imported site's other-language page files are dropped on import and deleted from GitHub the next time you publish.

- **Upgrades** — An upgrade delivers the site's menu only where it has none, adds framework-owned page settings without touching the author's, stamps the release date the framework declares, and is checked against the latest release before it commits. The post-upgrade screen lists only the steps that apply to you, and the upgrade page names the site it acts on. The upgrade page lists every file the upgrade deletes, and an upgrade that would delete one it did not list stops before changing anything. The steps after an upgrade are shown in the interface language.

- **Characters that break a build** — Characters a Telar build rejects, such as those carried in text pasted from a PDF, are removed on paste and before every commit. An object or glossary ID beginning with `#`, which Telar reads as a comment, is refused at publish.

- **Collaboration** — An editor alone in a project, or with the tab in the background, stays connected instead of reconnecting every 30 seconds or every two minutes. Collaborators whose tabs are in the background no longer drop out of the presence list, and reconnecting a tab no longer removes collaborators from the same browser's other tabs. A cancelled input-method composition no longer leaves its text behind, and a save that fails after its field has closed brings the draft back next time the field is opened.

- **Private repositories** — Importing a private repository is no longer refused. The wizard warns that GitHub Pages doesn't publish private repositories on free GitHub accounts, explains how to publish it (make the repository public or use a paid account), and asks you to confirm with Understood before you can continue.

- **Invitations and removals report what happened** — Inviting someone without a Compositor account now gives you the invitation link to send them, since the Compositor sends no email; a refused invitation or member removal now says why.

- **Version gate** — A site behind the latest Telar release keeps the Objects page open and refuses only the upload, and the upgrade page says why you were sent there.

- **Accessibility** — Dialogs are announced as dialogs and hold focus, the Markdown and site-description toolbars work from the keyboard, and popovers near the bottom of the window open above their anchor.

- **Interface language** — Sheet warnings and sync reasons are shown in the interface language, the GitHub App has one name in Spanish, and "Compositor" is capitalised wherever the interface names the product.

### Security and stability

- **One publish or upgrade at a time** — A publish, upgrade or objects commit now holds a lock on the site for the length of its request. No second one can begin while it stands, the Publish and Upgrade buttons say who holds it, and editing waits only while the request runs.

- **Editor freezes can no longer be forged** — The "publishing" and "upgrading" freeze is now held by the server, so a member can no longer freeze every collaborator's editor from their own browser, and each connection can update only its own presence entry.

- **Writes act on the site the page was opened for** — A write from a tab still showing one site, after another tab switched to a second site, is refused instead of being applied to the second site.

- **Membership is rechecked on open connections** — A removed member's open connection stops writing. Deleting an account closes the person's live connections, and deleting a course detaches its sites and removes its staff from them.

- **Account deletion** — An account that has contributed to another person's site can now be deleted. The account row is kept with the person's name only, so their credit in each project's history stays; a later sign-in creates a new account.

- **Unknown latest release pauses writes** — When the latest Telar release cannot be read, publish, upload, objects commits and repository deletion pause instead of proceeding as though the site were current.

- **Redirect after upgrade** — The upgrade page's return link no longer follows an off-site address passed in the URL.

- **Join codes are rate-limited** — Failed join-code redemptions are counted per user per hour.

### Data layer

Thirty-eight new D1 migrations. They add:

- Course projects: course and parent-site links on projects, a course marker on objects, the Instructor role, reusable join codes with no use limit or expiry, a per-account course-access flag and a redemption rate limit.
- Authorship and contributions: who last edited each entity, template authorship recorded as the template rather than a person, a table of who wrote in each entity with words written, an editing-time ledger, and a record of when a project's authorship was recovered.
- Collaboration persistence: a generation and sequence on each project's saved document, and a write fence enforced by database triggers, so that only the current collaboration session can save a project.
- Ordering: an order key on stories, steps, layers, objects, glossary terms and pages, so reordering never deletes and re-creates an entry.
- File fidelity: kept custom columns for steps, glossary terms and `project.csv`, kept page front matter, the story file each story was read from, earlier story IDs, the page and story files the Compositor answers for, and the last commit whose `objects.csv` was read.
- Objects work: a table recording objects operations until they finish, including ID changes.
- Glossary: each entry's kind, and the site's own kinds.
- Accounts and access: a deleted-account marker with triggers that keep a deleted account out of every membership, and each member's repository access and invitation state, with a table of access still to withdraw.
- Identity: unique object IDs and glossary term IDs within a project.

Several of these migrations rebuild tables, and none of them can be rolled back.

### Toolchain

- Added: `knap` (Markdown and YAML front matter serialisation), `katex` (maths preview), `entities` (HTML entity decoding that matches the site build).
- Test tooling: `vitest` 4 and `@cloudflare/vitest-plugin`, which runs part of the suite against real D1.

## v1.4.5-beta (2026-08-27)

A security patch: one onboarding action did not check project ownership.

### Fixes

- **Project unlinking now requires ownership** — The onboarding flow's unlink action, used to discard a partially created site and start over, checked only that the named project existed — not that it belonged to the signed-in user. Any signed-in user who knew or guessed a project's internal id could delete that project. The action now requires the caller to be the project's convenor, refuses everyone else, and the refusal does not reveal whether a project exists.

## v1.4.4-beta (2026-08-17)

A patch release: an upgrade interrupted by a transient GitHub error could not be retried.

### Fixes

- **An interrupted upgrade can now be retried** — An upgrade that stopped after its first commit had landed left the site stranded between versions, and every retry failed the same way: it replayed instructions to remove files the earlier attempt had already removed, which GitHub refuses. Retrying now skips removals that have already taken effect, so an interrupted upgrade finishes on the next attempt.

## v1.4.3-beta (2026-07-10)

A patch release: a Google Sheets warning that would not go away, and the KaTeX configuration file missing from framework upgrades.

### Fixes

- **Stale "Google Sheets is enabled" warning clears** — On a site that had
  switched from Google Sheets to the compositor, the settings page could keep
  warning that Google Sheets was the content source even though the site's
  configuration had it disabled and builds were already using compositor
  content. The settings page now checks the repository configuration before
  warning, corrects its records, and shows the actual state — an affected site
  rights itself the next time its settings page is opened.

- **Disabling Google Sheets can no longer be undone by a background save** —
  Turning off Google Sheets during a publish could be silently reverted in the
  compositor's records by a background save from an open editing session, which
  is how the stale warning above came about. The disable now propagates to the
  live collaborative document as well.

- **Framework upgrades now deliver the KaTeX configuration file** — Upgrading a
  site to Telar v1.6.0 or later through the compositor shipped the layouts and
  scripts that read the new `_data/katex.yml` configuration file, but not the
  file itself, breaking LaTeX rendering on the upgraded site. The file is now
  delivered with upgrades and restored at publish if missing. Note that
  `_data/katex.yml` is framework-owned: local edits to it are replaced on
  upgrade, matching the framework's own upgrade behaviour.

## v1.4.2-beta (2026-07-08)

Syncing repository changes back into the compositor is the focus of this release: it now works on sites with active editing sessions, surfaces genuine conflicts for you to resolve, and no longer overwrites unpublished work.

### New features

- **Sync review surfaces conflicts** — When a field changed in both GitHub and the compositor since the last sync, the review now shows both versions with a keep-mine / use-GitHub choice per field, instead of silently applying one. Anything that changed on only one side still applies automatically.

### Fixes

- **Accepting repository changes now sticks on active sites** — On a site with a live editing session (nearly any site in use), accepting changes from GitHub was saved to the database but not to the live collaborative document, so the next background save reverted it within about half a minute — the sync appeared to succeed, then quietly undid itself. Accepted changes now flow through the collaborative document and persist.

- **Syncing no longer discards unpublished work** — Accepting repository changes could overwrite fields you had edited in the compositor but not yet published. Sync now leaves your unpublished edits untouched unless you explicitly choose the GitHub version, and tells you what it left alone.

- **New objects and stories from the repository sync in** — Objects and stories added directly in the repository were listed in the sync review but not created when you accepted; they are now inserted.

- **Objects deleted in the compositor stay deleted** — A deleted object could reappear after a sync. Deletions now hold.

- **Repository edits to more published fields show in sync** — Edits made directly in the repository to an object's alt text, source URL, thumbnail, and custom columns, to a story's "show sections" setting, to glossary titles, and to the site theme now appear in sync review instead of silently staying out.

- **Story layers that reference a content file import correctly** — A story step whose layer content lives in a separate file now imports that file's content, instead of storing the filename as the content.

- **Warning before publishing a private story with no access key** — A private story without a site-wide access key produces a build that fails on newer Telar versions; the publish page now warns before you publish.

- **A remote deletion of the step you are viewing is now detected** — When a collaborator deleted the step you had open, the change was not always registered locally; it now is.

- **The editor background image loads** — A missing asset left the editor's textured background blank; it is now included.

### Internal

- New stories get cleaner, collision-free URL slugs.
- Configuration writers share a single YAML block-and-scalar parser, fixing a commented-out URL line that read as empty.
- A field registry declares where every content field lives across the database, collaborative document, publishing, import, sync, and hashing, with a generated test suite that catches a field wired into some subsystems but not others.

## v1.4.1-beta (2026-07-06)

A patch release for collaborative editing: phantom deletion notices, deletion notices that guessed at the deleter, and story details silently lost at creation.

### Fixes

- **No more phantom "deleted" notices on the Objects page** — Creating an object could show every editor in the project a false "was deleted" notice about half a minute later, when the object's permanent database id was assigned. The notice now fires only for genuine deletions.

- **Deletion notices no longer guess who deleted** — When another collaborator deleted a story, page, or step, the notice named a connected collaborator as the deleter — but a deletion carries no record of who performed it, so the name shown could be the wrong person. Notices now simply say what was deleted. The notice's Undo button, which did nothing when clicked, was also removed.

- **New stories keep their subtitle and byline** — The subtitle and byline entered in the story-creation form were discarded, leaving both blank on the created story. They are now saved.

### Internal

- The Stories page computes step counts from the active project's stories only, instead of aggregating every project's steps.
- The collaboration client's compatibility assumptions about its websocket library are now pinned by tests, so a dependency upgrade that would break project-deletion notifications fails in CI instead of silently.
- Dead code and stale comments removed in the stories route.

## v1.4.0-beta (2026-07-06)

A creation release: new sites are now born clean and ready to use, set up through a short wizard instead of a repair step; more of the interface is translated; and a batch of collaboration and sync fixes.

### New features

- **Guided site creation** — Creating a new Telar site now opens a short wizard that collects the site's name, title, description, and language up front, instead of a single repository-name field. Those details are written into the new site before its first build.

- **New sites start clean** — A newly created site now comes correctly configured, with a single language-matched starter story and glossary entry and no "repair" step. Previously the create flow handed you a site to fix — turn off Google Sheets, correct the URL — and pre-filled your workspace with demo content pulled from a shared example sheet. New sites are now created empty and correctly set up from the start.

- **Create a site in an organization** — When your GitHub account belongs to organizations, the create flow now lets you choose an organization as the home for the new site's repository, not just your personal account.

- **Cancel a pending invitation** — Convenors can now cancel an invitation that was sent but not yet accepted, from a pending-invitations list in the collaboration sidebar. Previously an invitation could be sent but never withdrawn, so a mistaken or superseded invite held a collaborator seat until it was accepted.

### Fixes

- **Repository edits to the site's language now show up in sync** — Changing the site's language (`telar_language`) — along with the site logo, story key, or homepage collection layout — directly in the GitHub repository was invisible to the compositor's sync review, so the change silently stayed out. These fields are now tracked, so a repository-side edit appears in the sync review like any other change.

- **"Review changes" reopens the sync review** — The "Review changes" action on the out-of-sync status pill, and the matching link on the publish page when the repository has moved ahead, now reliably open the full repository-sync review. They previously led to a dead end.

- **Image alt text survives import** — A story image's alt text is now preserved when a story is imported from the repository and republished, instead of being dropped — keeping published sites accessible.

- **Story-deletion notice shows the right story** — Deleting a story could surface a previously-deleted story's title in the notice other editors see; the notice now shows the title of the story that was actually deleted.

### Interface language

- **More of the interface is translated** — A sweep across the objects, onboarding, collaboration, glossary, editor, status, start, team, and dashboard areas translated the remaining English-only text — build-progress labels, status pills, empty states, and accessibility labels among them — so the interface reads consistently in the selected language.

### Data layer

- A new `origin` field on projects records whether a project was created in the compositor or imported from an existing repository. Existing projects default to "imported", which is correct for every project created before this release. The migration is additive and backwards-compatible — self-hosters can apply it without losing the ability to run the previous version.

## v1.3.9-beta (2026-06-23)

A navigation labelling fix for Spanish sites.

### Fixes

- **Navigation menu reads in Spanish on Spanish sites** — On a published site set
  to Spanish, the built-in "Objects" and "Glossary" menu links were appearing in
  English. They now publish with their Spanish labels (Objetos, Glosario), so the
  top menu matches the rest of the site. Republish your site to apply the fix.

## v1.3.8-beta (2026-06-22)

A fix release for object registration.

### Fixes

- **Registering five or more objects at once now works** — Importing several
  unregistered images in one go (five or more) could fail after the images had
  already been saved to your repository, leaving them missing from your objects
  list and `objects.csv`. Registration now saves them in smaller batches, so any
  number of objects registers reliably. If you were affected, open the objects
  list and click Retry — the saved images will be picked up.

## v1.3.7-beta (2026-06-22)

A tablet and mobile release. The compositor now adapts to phones and
tablets, so you can build and edit a site from a touch device, not just a
desktop.

### New features

- **Works on tablets and phones** — Every tab — objects, the story editor,
  glossary, pages, and site settings — now reflows to fit smaller screens,
  with larger touch targets and no accidental zoom when you tap a field.

- **Touch-friendly reordering** — Reordering steps, pages, stories,
  navigation items, and homepage sections now works with a brief
  press-and-hold before you drag, so a normal swipe still scrolls the list
  instead of grabbing an item.

- **Story editor on small screens** — The editor adapts to three layouts: the
  writing area and the image stacked in one scrolling view on phones, a
  side-by-side view on tablets, and the full three-column layout on desktop.
  The steps list opens in a drawer and is open by default. Held in landscape
  on a phone, the header slims and the tab bar tucks away to give the editor
  more room, with a one-time hint suggesting you turn the phone sideways.

- **Framing viewfinder in the editor** — The editor's image viewer now shows
  a centre target and a safe-area circle, so you can frame the part of an
  object that stays visible on every visitor's screen, whatever the shape of
  their device.

### Fixes

- **Object list rows fit on phones** — On a narrow screen an object's year
  and status now tuck under its title instead of being squeezed off the
  edge, so long titles are no longer cut to a single letter.

## v1.3.6-beta (2026-06-11)

A localization and labelling fix release.

### Fixes

- **Activity feed reads correctly in Spanish** — Action words and item types in
  the Start-tab activity feed (edited, added, story, settings, and so on) now
  translate, and the feed shows a setting's friendly name or a story's title
  instead of a raw identifier.

- **Object usage counts are per-project** — The "used in N steps" count on the
  Objects tab now counts only the steps in your own project, instead of adding up
  references across every project that shares an object identifier.

- **Untitled items show a label, not an identifier** — Objects, stories, pages,
  and terms without a title now show "Untitled" everywhere they are listed,
  rather than their internal slug or id.

- **Spanish across more of the interface** — The sync review dialog, accessibility
  labels, and a number of buttons, field labels, and placeholders that were
  English-only are now fully translated.

## v1.3.5-beta (2026-06-10)

A reliability fix release for the glossary and publishing.

### Fixes

- **Glossary term ID renames now persist** — Renaming a term's identifier could
  be lost on the next sync, leaving published links pointing at the old ID.
  Renames are now saved reliably. The same fix applies to object IDs.

- **Duplicate glossary terms keep their definitions** — When two terms ended up
  sharing the same identifier, saving could drop one of them along with its
  definition. Both terms are now preserved, with one automatically given a
  unique identifier.

- **Renaming a page removes the old file on publish** — Changing a page's slug
  left an orphaned copy of the old page in the repository. Publishing now
  deletes the stale file.

## v1.3.4-beta (2026-06-10)

A follow-up fix for the glossary editor.

### Fixes

- **Glossary definitions now save in full** — Typing a term's definition could
  lose everything after the first character or two. Definitions are now captured
  completely as you type.

## v1.3.3-beta (2026-06-10)

A small fix release for the glossary editor.

### Fixes

- **Glossary definitions no longer lose text while you type** — Editing a
  newly-created term's definition could drop everything after the first
  character or two when the term was first saved in the background. The editor
  now keeps the term selected through that save, so definitions are typed and
  saved in full.

## v1.3.2-beta (2026-06-09)

A reliability release focused on image uploads and object data. Object
metadata now saves dependably, a failed upload surfaces a clear reason and can
be retried without creating duplicates, and several collaborative-editing edge
cases that could make objects briefly disappear now self-heal. No new D1
migrations, environment variables, or bindings.

### New features

- **Stories-section intro** — The homepage editor now has an optional intro
  paragraph for the stories section, shown above your stories when set.

### Reliability and bug fixes

- **Object credit, source, type, and subjects now save reliably** — These
  fields round-trip through the collaboration snapshot and back-fill on load
  for existing projects, fixing cases where an edited credit line could revert.
- **Image upload is more dependable** — A failed registration after the image
  was committed no longer leaves the upload stuck or the object stranded;
  retrying is safe and never creates duplicates.
- **Clearer upload errors** — When an upload can't proceed, the message now
  explains why (for example, an invalid object ID) instead of a generic
  "check your connection."
- **Object IDs are tidied automatically** — Spaces or capital letters in an
  object ID no longer block the upload.
- **Objects no longer briefly disappear** — Self-healing reconciles objects,
  stories, and steps that could vanish after certain collaborative edits.
- **Site-config repair stays applied** — Repairing a site's configuration
  during onboarding now coordinates with live collaboration so the fix isn't
  overwritten.

### Under the hood

- **Workers observability enabled** — Server-side errors are now captured with
  stack traces, so issues can be diagnosed from logs.
- Image and object commits now use the GitHub App installation token, removing
  a class of permission failures.

## v1.3.1-beta (2026-06-07)

A patch release hardening the framework-upgrade flow for sites whose GitHub App installation hasn't yet approved the "workflows" permission, plus two bug-report improvements. Upgrading adds one backwards-compatible D1 migration; no new environment variables or bindings.

### Upgrade reliability

- **A rejected workflows permission can no longer leave a site half-upgraded** — When an upgrade modifies a site's GitHub Actions workflow files but the GitHub App installation hasn't been granted the workflows permission, the commit used to fail after the version had already been bumped. The upgrade now lands the content changes first and holds the version bump (and the workflow files) for a second commit, so a rejected workflows write leaves the content upgrade intact and the version unchanged — and the next upgrade re-fires cleanly.
- **"Review permissions on GitHub" link no longer 404s** — The link shown when an upgrade hits a missing permission pointed at a page that doesn't exist on GitHub. It now opens the installation's settings page, where the pending permission can be approved.
- **Sign-in prompt to approve the workflows permission** — Convenors whose installation predates the workflows permission now see a one-time notice at sign-in explaining they need to approve it before upgrading, shown after the welcome and "What's new" prompts.

### Bug reports

- **Reports capture the project they came from** — A filed bug report now includes the active project's repository, so issues arrive with the context needed to reproduce them.
- **The maintainer is notified** — Filed issues now mention the maintainer so they are notified directly.

### Data layer

- D1 migration 0034 adds two nullable columns to `projects` (`gh_workflows_write_missing`, `gh_install_target_type`) that cache each installation's workflows-permission state, so the sign-in prompt costs no extra GitHub call per navigation. Additive and backwards-compatible — existing rows read as unknown and fail open (no prompt) until the next GitHub-status poll fills them.

## v1.3.0-beta (2026-06-06)

The largest compositor release since v1.0.0-beta: a top-to-bottom redesign of the workspace, real-time collaboration moving into open beta, and a wave of stability and user-reported bug fixes. Upgrading runs eight D1 migrations — one of them, dropping a vestigial column, is forwards-only. No new environment variables or bindings.

### New features

- **Redesigned workspace** — A refreshed visual identity across the whole app: a new type system, palette, and a set of shared UI primitives that bring every tab into one consistent design language. The header, tab navigation, and project switcher were rebuilt around it.
- **Guided Start tab** — A new landing tab inside each project that orients you: a workflow map showing the six steps of building a Telar site (configure, objects, stories, glossary, pages, publish) with the live state of each, an activity feed of the latest edits, short documentation excerpts you can read in a drawer without leaving the compositor, and a first-run checklist tailored to whether you convene the project or collaborate on it.
- **Site-status pill** — A single status indicator in the header that shows where the site stands and opens the right popover: a step-by-step publish progress tracker while a build runs, an "in sync" / "GitHub has changed" view, and a prompt when a new Telar version is available.
- **Real-time collaboration — open beta** — Working on a site together with your team is now in open beta, with live presence (live, reconnecting, or working solo), an in-app notice while the feature is in beta, and a welcome when someone adds you to a project. Edits save automatically, and nothing goes live until the convenor publishes.
- **Scoped undo and redo** — Undo now affects only your own recent edits, never a teammate's, with a toast (and one-click reverse) when an undo touches something off-screen, and a clear "nothing of yours to undo" message.
- **Rebuilt glossary editor** — Rename a term and see what it affects, trace where each term is used, and preview entries live as you edit.
- **Restructured story editor** — The story editor was reorganised around steps and layers, with clearer per-step and per-layer labels.
- **One add-object dialog** — Uploading an image, pasting an IIIF manifest, and linking external media (Vimeo, YouTube, Google Drive) now happen in a single add-object dialog, alongside a refreshed objects table.
- **Rewritten Pages and Publish** — Publish now shows what's changing and what was checked before you commit, with clearer success and failure cards.
- **Rich site-description editor** — The homepage description is now a collaborative inline-HTML editor (bold, links) with a view/edit toggle, replacing a plain-text field that had been silently dropping links.
- **Project switcher** — Switch between your projects, or add and remove a repo, from the header.
- **Activity log and "What's new" card** — Projects keep an activity log, and a dismissable, bilingual "What's new" card greets you at sign-in after a release.

### Data layer

- D1 migrations 0026–0033: an activity-log table, a per-collaborator "welcomed" stamp, a created-by column, a GitHub-status cache, object dimensions and extra columns, glossary related-terms, and a last-seen-release stamp. Migration 0028 drops the vestigial `objects.order` column and is **forwards-only** — self-hosters cannot roll the database back past this release without manual schema work. The rest are additive and backwards-compatible.

### Security and stability

- **Multiplayer hardening** — Closed several access-control gaps where one user could act on another's project, made a removed collaborator's live session end immediately, and made snapshot ordering and de-duplication robust under concurrent editing.
- **Authentication hardened; broader key support** — Sign-in paths were hardened, and the GitHub App integration now accepts both PKCS#1 and PKCS#8 private keys.
- **Faster navigation** — GitHub status is cached between checks so moving between tabs stays fast, and the cache is cleared on publish so status stays accurate.
- **Framework files self-heal on publish** — A site missing its `package-lock.json` (required since the framework's build switched to `npm ci`) now has it restored automatically on the next publish.
- **Readable settings changes** — Settings changes now appear in human-readable form in both the commit message and the unpublished-changes popover, instead of raw keys.

### Bug fixes

- **Turning off demo content now works** — Nested settings such as "show demo content" were silently dropped at publish, so toggling demo content off never reached the live site. Publish now writes the nested `story_interface` and `collection_interface` blocks (and `telar_theme`) back to `_config.yml`, so every toggle takes effect.
- **Editing a brand-new story no longer errors** — Opening a just-created story, or navigating to one that doesn't exist yet, now shows an in-app recovery card instead of crashing the page.
- **Renaming a layer button no longer fails** — Editing the label or expander on a freshly-created layer no longer triggers a failed save.
- **Publish no longer ships stale content** — If a pre-publish snapshot fails, publish now stops instead of shipping the previous state.

## v1.2.1-beta (2026-05-29)

A patch release with three fixes, all live on production. No D1 migrations, no
binding changes, no new environment variables — upgrading is a deploy.

### Bug fixes

- **Welcome message editor no longer crashes and now saves** — Editing (or clearing) the homepage Welcome Message crashed the page with a "Something went wrong" error and discarded the edit. The editor now saves changes reliably as you type. The canned framework default shows as a placeholder when the field is empty, so you start from a clean slate and type to replace it.
- **Dashboard timestamps no longer cause a hydration mismatch** — The "Synced …" relative timestamps on dashboard story cards rendered differently on the server and the client (date format and timezone), triggering a React hydration error on load. Timestamps are now computed consistently and localised.

### Stability

- **Site config is escaped and self-heals on publish** — Config string fields are now escaped when writing `_config.yml`, and a corrupted `_config.yml` is repaired on the next publish instead of failing.

## v1.2.0-beta (2026-05-11)

A new Account page for identity, preferences, projects, and account deletion; a bug-report button that captures runtime context for issues; persistent UI language across devices and seeded into newly-created sites; and a more accurate publish change summary built on per-entity content hashing.

### New features

- **Account page** — `/account` is the new top-level user route, replacing the Settings link in the header dropdown. Five sections: Profile (name, avatar, joined month), Preferences (editor UI language and presence-cursor colour), Connected sites (every project the user belongs to with a kebab for delete-or-leave), GitHub access (every installation granted, with deep links to GitHub's management page), and Danger zone (full account deletion with a live collaborator-count warning)
- **Persistent UI language** — Language choice now persists to D1. Signing in on a new device restores the previously chosen language; creating a new site seeds `telar_language` in the generated `_config.yml` from the same preference, with a soft-fail amber warning surfaced on the Account page if the patch can't be applied
- **Bug report button** — Header now carries a bug-report button. Clicking it opens a panel pre-filled with the user's locale, recent console errors, the build SHA, and attachments the user can drag in, then submits as a GitHub issue against the compositor repo with a redacted payload. A post-crash variant renders inside route ErrorBoundaries so a user can still file a report when the page they were on has stopped working
- **Orphan-story handling** — When a story row in `project.csv` has been removed but the per-story CSV is still in the repo, the dashboard surfaces a banner. "Restore as drafts" pulls each orphan back into the project as a new draft; "Ignore" writes the orphan IDs to a `.compositor-ignored` file so they stop being flagged on every sync. Restores route through the project's Durable Object so live collaborators see the new drafts appear without reloading
- **Sync mismatch modal** — The Sync flow surfaces a four-mode modal that distinguishes untracked-files-only divergence from stale-HEAD, repo-side drift, and conflict states. Empty-state copy makes it clear when there is no actionable divergence
- **Telar v1.3.0 framework upgrade support** — The upgrade flow now recognises the v1.3.0 framework's homepage layout. On upgrade, the compositor hash-gates a replacement of `about.md` and the localised welcome body (only if untouched), removes obsolete frontmatter literals from the homepage's `index.md`, and silently creates `acerca.md` for Spanish sites that still carry the unedited v1.2.1 `about.md`. The homepage editor renders the v1.3.0 defaults as faded placeholders when the user hasn't customised them
- **Onboarding safety checks** — The connect flow now warns when the chosen repo is private and the user's GitHub plan can't be verified, alerts when the site's `telar_theme` isn't a recognised theme, and pre-checks installation scope before the user commits to a repo
- **Live deletion notifications** — Deleting a project or removing a collaborator now broadcasts over the project's WebSocket to every connected editor, so collaborators see a sticky toast and get cleanly disconnected instead of finding out by silent failure

### Data layer

- D1 migration 0025: `users.language_preference` (a write-once cookie default that nothing read) replaced with `users.ui_locale` (NULL means never actively chosen; non-null is the user's locked UI locale). **Forwards-only** — self-hosters cannot roll the database back past this release without manual schema work
- Bilingual CSV column added to `project.csv` for sites upgrading from older Telar framework versions: `show_sections` / `mostrar_secciones` (the column was already supported in v1.1.0 of the compositor; the v1.1.0→v1.2.0 manifest now backfills it on user repos)
- Per-entity content hashing — the publish change summary now hashes each story, page, object, and glossary term independently. The Review modal lists what was added, changed, and removed at per-entity granularity, and the commit body uses Added / Changed / Removed sections to match. A format-version sentinel detects mismatched snapshots so older saved state falls through to a safe full-recompute
- Order-only changes no longer trigger false-positive change rows in either the Sync modal or the publish change summary: object order, story order, and page order are excluded from the relevant diffs and hashes

### Security and stability

- **Empty-title pages now blocked at publish** — A page missing its title used to surface as a non-blocking warning. The publish pipeline now refuses the commit and surfaces the offending page in the Checks step with a direct link to fix it
- **Account deletion no longer leaves dangling projects** — Deleting your account auto-cascades any project on which you were the sole convenor, removing collaborator rows and the project record in one D1 batch. The signin page surfaces an "account deleted" banner so a tab that was open on a since-deleted account does not loop on failed-auth state
- **Sync reimport now journals before mutation** — Reimporting a project from the repo snapshots existing state before deletion and restores on failure, so a mid-reimport crash no longer leaves the project in a half-imported state
- **Repo HEAD cache with publish eviction** — Sync now caches the repo HEAD between checks within a single session and evicts the cache after a successful publish, reducing GitHub API pressure while keeping every publish accurate to actual repo state
- **Per-entity hashing back-compat** — When a project's snapshot predates per-entity hashing, the change summary surfaces existing pages and glossary terms as Modified once on the first run rather than treating the upgrade as a full rewrite

### Bug fixes

- **Review modal humanises all settings keys** — Settings changes in the publish Review modal previously showed raw keys for non-language settings; every setting now renders in human-readable form
- **No more duplicate `story_key` entries in `_config.yml`** — Repeated publishes used to append a fresh top-level `story_key` each time; only one is written now
- **Publish change summary reflects current state** — The publish loader now forces a Durable Object snapshot before reading from D1, so the summary reflects the latest collaborative edits instead of occasionally stale state
- **Step rows sort by step number on publish** — The story-CSV serialiser now sorts steps by step number; previously the CSV could emerge out of order after certain reorder-then-publish sequences
- **`telar_language` no longer dropped on publish** — The `_config.yml` serialiser threads `telar_language` through correctly, fixing a regression where republishing reset the field
- **Story-deletion toast names the right story** — Deleting a story used to surface the previously-deleted story's name in the toast; the key extractor now stabilises across the underlying `_id` backfill
- **New page nav tab tracks the latest title** — The nav tab label now tracks the page title after the slug is set, instead of pinning the early slug value
- **Auto-slug debounced and replaces the temporary slug** — The first keystroke in a new page's title no longer locks the URL; auto-slug is 600ms-debounced, and adding a page replaces the placeholder `untitled-page-N` slug with the title-derived slug as the user types
- **Untitled new pages now appear in the nav** — Adding a page used to leave it un-navigable until a title was set; the nav now surfaces a tab immediately on creation
- **Drag-reorder of pages-tab nav preserves entries** — Reordering tabs by drag could drop entries; the reorder helper now preserves all entries and corrects an off-by-one in the destination index
- **Navigation recovers from corrupted Y.Array state** — Sites that had been affected by an earlier collaboration-corruption bug now self-heal on load by sanitising the navigation Y.Array
- **Drag-reorder of editor steps preserves order across snapshots** — The editor's reorder-in-place helper drops a stray off-by-one that could shift a row past its intended slot under certain conditions
- **Site URL re-verified server-side on object commits** — The commit-objects action re-verifies the site URL server-side, blocking an edge case where a stale client URL could land in the commit
- **Dashboard status-bar timestamps clarified** — Last-published and last-synced labels drop trailing destinations for clarity, the last-published string is shortened to avoid overflow on narrow viewports, and the redundant "View site" affordance that surfaced twice has been removed

### Toolchain

- Build script now injects `BUILD_SHA` at compile time (`git rev-parse --short HEAD`), wired through Vite `define` and an ambient type declaration. The bug-report payload includes this so an issue ties back to a specific build
- A `data-env` attribute on `<html>` exposes the environment (production / staging / dev) to client code, used by the bug-report flow to label which environment a report came from
- i18next's global HTML-escape pass disabled — placeholder interpolation in some keys was double-escaping React-managed markup; React's own rendering remains the escape boundary

## v1.1.0-beta (2026-05-04)

Story sections with a table of contents, a collection-first homepage layout, a deploy smoke test that catches bundle-time crashes vitest can't see, and a swap from `isomorphic-dompurify` to `sanitize-html` for cleaner worker-bundle compatibility.

### New features

- **Story sections** — Stories can be broken into chapters with a new section-card step kind. The story sidebar gains a "+ Add section title" button alongside "+ Add step", and each section card renders as a centred heading-only step in the editor (no IIIF viewer, no layers)
- **Table of contents on title cards** — Per-story toggle on the title card surfaces section headings as a TOC on the published story; the toggle sits inline below the byline and shows a helper line when no section cards exist yet
- **Collection mode** — New homepage layout option that leads with objects (large thumbnails) and shows stories below. Toggle lives on the Config tab under Collection interface

### Data layer

- D1 migrations 0022–0024: `steps.kind` (media | section), `stories.show_sections` boolean, `project_config.collection_mode` boolean
- Bilingual CSV columns: `show_sections` / `mostrar_secciones` on `project.csv`; `kind` derivation from the empty-`object` column convention on `stories.csv`
- Defensive empty-object write for kind=section steps in publish output, so the framework's section-card signal is preserved even if internal state has drifted
- `collection_mode` round-trips through `_config.yml` as an unquoted boolean

### Security and stability

- **HTML sanitiser swap** — Replaces `isomorphic-dompurify` with `sanitize-html`. The policy preserves the same allowlist behaviour and continues to reject `data:image/svg+xml` on `<img src>`. `sanitize-html` runs natively in the worker without pulling Node-only dependencies into the bundle
- **Predeploy smoke test** — `npm run deploy` now runs `npm run build && npm run smoke` before `wrangler deploy`. The smoke harness boots `wrangler dev` against the built bundle, hits `GET /`, and aborts deploy on any 5xx — catching the class of bundle-time errors that typecheck and vitest can't surface

### Toolchain

- Typecheck CI workflow runs `tsc --noEmit` on every push to main and every PR
- TypeScript strict-narrowing fixes in `_app.dashboard.tsx`, `_app.objects.tsx`, `_app.objects.$objectId.tsx`, `_app.pages.tsx`, and four IDOR-guard tests so the codebase passes typecheck cleanly
- New dependencies: `sanitize-html`, `@types/sanitize-html`
- Removed: `isomorphic-dompurify`

## v1.0.1-beta (2026-05-03)

Security hardening and stability fixes following the v1.0.0-beta launch. Tightens authorisation across every authenticated route, sanitises rendered markdown and image URLs, locks down the collaboration Durable Object's internal endpoints, and relicenses the compositor under AGPL-3.0.

### Relicense

- **AGPL-3.0** — Telar Compositor is now licensed under the GNU Affero General Public License v3.0. Anyone may use, modify, and self-host the compositor; running a modified version as a network service for others requires publishing the modifications under the same license. The trademarks "Telar", "Telar Compositor", "AMPL", and the associated logos remain outside the AGPL grant

### Security hardening

- **Per-project membership enforcement** — Every authenticated route loader and action now resolves the active project via a shared `requireProjectMember` helper; non-members get a 403 instead of seeing other projects' data
- **HTML sanitisation in markdown previews** — `marked.parse` output is run through `isomorphic-dompurify` before reaching React, blocking script injection and unsafe attributes in narrative previews and glossary bodies
- **Image URL allowlist** — Markdown image refs and IIIF manifest URLs reject `userinfo`-bearing URLs and `data:image/svg+xml`; only safe http(s) and `data:image/{png,jpeg,gif,webp}` schemes are accepted
- **Shared session-cookie helpers** — Cookie parsing and user-id resolution moved into `workers/auth.ts`, so the worker, can-delete handler, and snapshot endpoint all run the same hardened path
- **Signed internal marker on Durable Object endpoints** — `/snapshot` and `/reset` now require an HMAC-signed marker from the worker; outside callers cannot reach them even with a valid session
- **Server-side `canDelete` on Yjs deletes** — Structural deletes through the collaborative editor route through a server-side handler that re-checks role and project membership; reorder and clone integrity preserved across concurrent edits
- **Atomic cascade unlink** — Removing a project's members, invites, pages, and project link is now issued as a single D1 batch, so a partial failure can no longer leave dangling rows

### Reliability

- **Yjs revert flag** — Structural ops are guarded by an `isReverting` flag so they cannot double-apply against a Y.Doc after a server-side revert
- **Navigation editor** — Config tab now hosts a dedicated editor for the site's top navigation
- **Feature UI refresh** — Collaborator modals, dashboard rows, onboarding forms, and story rows reworked for clearer affordances and consistent layout

### Bug fixes

- **Onboarding wizard done-step** — Fixed a `ReferenceError` on `createSessionStorage` that crashed the final step of the onboarding flow

### Toolchain

- New dependency: `isomorphic-dompurify`
- Tighter `Uint8Array<ArrayBuffer>` typing on Web Crypto helpers
- `npm run typecheck` now passes `--noEmit` to `tsc`

## v1.0.0-beta (2026-04-17)

Real-time multi-user editing, in-app framework upgrades, and the pages and glossary editors that bring the compositor to feature parity with Telar 1.2.0. The largest release in the compositor's history.

### Real-time collaboration

- **Up to 6 editors per project** — Members work in the same project simultaneously and see each other's changes instantly. Built on Yjs with a Cloudflare Durable Object per project; state survives reload and disconnect
- **Presence avatars** — Header shows everyone currently in the project, with a hover tooltip indicating which page they're viewing or editing
- **Per-field "currently editing" indicators** — Inline fields show a coloured highlight when another member is typing in them
- **Convenor / collaborator roles** — Project owners can invite collaborators by email; collaborators can edit but not delete other people's work or run destructive actions
- **Contribution tracking** — Donut chart in the new collaboration sidebar shows each member's edit share, sourced from per-field authorship metadata
- **Shared undo/redo** — Ctrl/Cmd+Z works across all collaborative surfaces and respects other members' concurrent edits
- **Snapshot integrity** — Server-side guard prevents Y.Array duplication during snapshot persistence

### In-app framework upgrades

- **One-click upgrade flow** — Detect new Telar releases and run the framework migration on the user's repo without leaving the compositor
- **Bundled migration manifests** — Five hand-authored migrations cover every framework transition from v0.9.2-beta through v1.2.0; manifests for newer releases ship as GitHub Release assets
- **Freeze modal during upgrades** — All connected clients see a full-screen overlay while the upgrade runs; non-owners auto-reload when it completes
- **External version drift detection** — If someone changes the framework version in GitHub directly, the dashboard surfaces a toast on next sync
- **Manual-step rendering** — Upgrades that require user action surface the steps in the done screen with markdown bodies and "Read more" links

### New content surfaces

- **Pages editor** — First-class editor for static pages with sortable navigation, slug uniqueness enforcement, and bilingual support
- **Glossary editor** — Two-column editor for glossary terms with markdown bodies and `[[term_id]]` link insertion from any markdown surface

### Editor improvements

- **Layer panel** — Per-step layer editor with drag-to-reorder
- **Refined step layout** — Tightened title-card, narrative, and viewer columns; consistent inline editing across all fields
- **Glossary link button** in the markdown toolbar with searchable term picker
- **Image upload metadata flow** — Walks users through file selection, metadata entry, and dismiss confirmation before the commit-and-build

### Onboarding and dashboard

- **Dashboard tabs** — Site / Team / Settings tabs with a five-step workflow guide on the Start page
- **Pagination of installation repos** — Onboarding search now sees every repo in the installation, not just the first page
- **Cascade unlink** — Removing a project also clears its members, invites, and pages
- **Connected sites** — Onboarding separates already-connected sites with open/resume actions
- **Install on another account** — Inline callout to install the GitHub App on additional accounts or organisations
- **Page count in import progress** — Onboarding surfaces page count alongside object and story counts
- **Refreshed layout chrome** — Header, footer, tab nav, restriction banner

### Bug fixes

- **YAML escape in published output** — Page titles or nav labels containing `:`, `"`, or newlines no longer produce malformed Jekyll output
- **Sync divergence banner** — Banner now actually shows when there's real divergence between repo and compositor; previously always silently disabled
- **Object delete leaves no orphans** — Deleting an object now removes both the metadata row and the image files from the repo; previously files accumulated as orphans
- **Rich paste no longer duplicates content** — Pasting HTML into the markdown editor no longer inserts the markdown twice
- **CSV genre column** — Object exports now include the `medium_genre` column for all object operations

### Infrastructure

- D1 migrations 0015–0021: collaboration tables, Yjs state blob, presence colours, contributions JSON, objects order, navigation slug uniqueness
- New dependencies: `yjs`, `y-websocket`, `y-codemirror.next`
- Cloudflare Durable Object binding (`COLLABORATION` → `ProjectCollaborationDO`)
- TypeScript clean across `app/`, `workers/`, and `tests/`

## v0.3.0-beta (2026-04-09)

Create new site flow — users can generate a fresh Telar site from the repo template without leaving the compositor.

### New features

- **Create new site from template** — Single-field form generates a brand-new Telar site via GitHub's repo template API. Defaults to your personal account; creating in an organisation requires an explicit account picker. Includes debounced name-availability checking and an inline progress view
- **Installation scope prompt** — Reusable component guides users through granting the GitHub App access to a specific repo when the site they selected is outside the App's current scope
- **Orphan repo badge** — Repos that exist in the user's GitHub account but aren't yet visible to the compositor now display a "New — connect to continue" badge in the repo list
- **Connect flow view-mode toggle** — The connect step surfaces a "Create new site" CTA alongside the existing repo picker, with a single toggle between the two modes

### Bug fixes

- The "View site" button at the end of the publish sequence now always renders, falling back to the default GitHub Pages URL pattern when the project's stored Pages URL is not populated, and is stacked on its own line above the View commit link

## v0.2.0-beta (2026-03-24)

Framework v1.0.0 compatibility — video/audio story steps, clip capture, and media type detection.

### New features

- **Video embed support** — YouTube, Vimeo, and Google Drive videos render inline in the story editor viewer column
- **Audio player** — WaveSurfer waveform player with play/pause controls for audio story steps
- **Clip capture** — Record start/end timestamps from video and audio players; toggle loop playback per step
- **Media type detection** — Automatic detection of IIIF, YouTube, Vimeo, Google Drive, audio, and text-only objects from source URLs
- **Media type badges** — Step sidebar shows Video, Music, or Text icons per step
- **Object type relabel** — "Type" field renamed to "Genre or Medium" to match framework v1.0.0 CSV column

### Data layer

- D1 schema migration adds `clip_start`, `clip_end`, `loop` columns to steps table
- CSV export includes clip fields with bilingual column mappings
- Import reads clip/loop values from framework v1.0.0 story CSVs
- Objects CSV column `object_type` mapped to framework `medium_genre`
- Round-trip publish preserves all clip and media type data

## v0.1.0-beta (2026-03-22)

First release — full story composition workflow from GitHub sign-in to published site.

### Authentication and onboarding

- GitHub App sign-in with encrypted token storage and transparent refresh
- Repo connection wizard: detect Telar sites, import content from CSV or Google Sheets
- GitHub Pages enablement during onboarding

### Dashboard and stories

- Pedagogical landing page with site preview sections and inline editing
- Stories tab with drag-to-reorder, creation, deletion, draft/private toggles
- Multi-project support with project switching

### Objects manager

- Object list with thumbnails, status indicators, and featured toggle
- Metadata editing with IIIF manifest auto-fetch for external objects
- Image upload with metadata entry and background IIIF tile generation
- Immediate CSV commit to repo with GitHub Actions build tracking

### Story editor

- Inline editing for title, subtitle, byline, question, and answer fields
- IIIF viewer with pan/zoom and coordinate capture per step
- Step management: add, insert, delete, reorder with drag handles
- CodeMirror live preview editor with formatting toolbar, keyboard shortcuts, and rich paste
- Link popover, image insertion from URL or IIIF objects
- Alt text fields for objects and zoomed regions

### Publish and sync

- Change summary with pre-publish validation
- Atomic commit to GitHub via GraphQL, attributed to user
- Build progress tracking with GitHub Actions polling
- Re-sync detection on return with conflict warning
- Site version detection and one-click framework upgrade

### Infrastructure

- Cloudflare Workers + D1 with Drizzle ORM
- EN/ES internationalisation throughout
- YouTube/Vimeo iframe preservation on paste
- GitHub Actions control: [skip ci] support, targeted workflow dispatch
