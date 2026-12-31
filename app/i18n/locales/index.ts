/**
 * The bundled i18next resource tree — every namespace JSON for every locale,
 * imported statically so the worker ships translations with the bundle rather
 * than fetching them. A namespace file on disk is only live once it appears
 * both here and in `config.ts`'s `namespaces` list.
 *
 * @version v1.6.0-beta
 */

import type { Resource } from "i18next";

import enAccount from "./en/account.json";
import enCommon from "./en/common.json";
import enAuth from "./en/auth.json";
import enConfig from "./en/config.json";
import enDashboard from "./en/dashboard.json";
import enOnboarding from "./en/onboarding.json";
import enEditor from "./en/editor.json";
import enStories from "./en/stories.json";
import enObjects from "./en/objects.json";
import enPublish from "./en/publish.json";
import enUpgrade from "./en/upgrade.json";
import enHomepage from "./en/homepage.json";
import enPages from "./en/pages.json";
import enGlossary from "./en/glossary.json";
import enTeam from "./en/team.json";
import enCollaboration from "./en/collaboration.json";
import enStructural from "./en/structural.json";
import enBugReport from "./en/bug-report.json";
import enPopover from "./en/popover.json";
import enStart from "./en/start.json";
import enProjectSwitcher from "./en/project_switcher.json";
import enReleaseNotes from "./en/release-notes.json";
import enCourse from "./en/course.json";
import enContributions from "./en/contributions.json";
import enAdmin from "./en/admin.json";

import esAccount from "./es/account.json";
import esCommon from "./es/common.json";
import esAuth from "./es/auth.json";
import esConfig from "./es/config.json";
import esDashboard from "./es/dashboard.json";
import esEditor from "./es/editor.json";
import esOnboarding from "./es/onboarding.json";
import esStories from "./es/stories.json";
import esObjects from "./es/objects.json";
import esPublish from "./es/publish.json";
import esUpgrade from "./es/upgrade.json";
import esHomepage from "./es/homepage.json";
import esPages from "./es/pages.json";
import esGlossary from "./es/glossary.json";
import esTeam from "./es/team.json";
import esCollaboration from "./es/collaboration.json";
import esStructural from "./es/structural.json";
import esBugReport from "./es/bug-report.json";
import esPopover from "./es/popover.json";
import esStart from "./es/start.json";
import esProjectSwitcher from "./es/project_switcher.json";
import esReleaseNotes from "./es/release-notes.json";
import esCourse from "./es/course.json";
import esContributions from "./es/contributions.json";
import esAdmin from "./es/admin.json";

export default {
  en: {
    account: enAccount,
    common: enCommon,
    auth: enAuth,
    config: enConfig,
    dashboard: enDashboard,
    editor: enEditor,
    onboarding: enOnboarding,
    stories: enStories,
    objects: enObjects,
    publish: enPublish,
    upgrade: enUpgrade,
    homepage: enHomepage,
    pages: enPages,
    glossary: enGlossary,
    team: enTeam,
    collaboration: enCollaboration,
    structural: enStructural,
    "bug-report": enBugReport,
    popover: enPopover,
    start: enStart,
    project_switcher: enProjectSwitcher,
    "release-notes": enReleaseNotes,
    course: enCourse,
    contributions: enContributions,
    admin: enAdmin,
  },
  es: {
    account: esAccount,
    common: esCommon,
    auth: esAuth,
    config: esConfig,
    dashboard: esDashboard,
    editor: esEditor,
    onboarding: esOnboarding,
    stories: esStories,
    objects: esObjects,
    publish: esPublish,
    upgrade: esUpgrade,
    homepage: esHomepage,
    pages: esPages,
    glossary: esGlossary,
    team: esTeam,
    collaboration: esCollaboration,
    structural: esStructural,
    "bug-report": esBugReport,
    popover: esPopover,
    start: esStart,
    project_switcher: esProjectSwitcher,
    "release-notes": esReleaseNotes,
    course: esCourse,
    contributions: esContributions,
    admin: esAdmin,
  },
} satisfies Resource;
