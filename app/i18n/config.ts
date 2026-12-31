/**
 * Shared i18n configuration for Telar Compositor.
 *
 * Used by both server-side (i18next.server.ts) and client-side (i18next.client.ts)
 * setup to keep language configuration in one place.
 *
 * @version v1.6.0-beta
 */

export const supportedLanguages = ["en", "es"] as const;

export const fallbackLanguage = "en" as const;

export const defaultNS = "common" as const;

export const namespaces = [
  "common",
  "account",
  "auth",
  "dashboard",
  "editor",
  "objects",
  "publish",
  "onboarding",
  "config",
  "stories",
  "upgrade",
  "homepage",
  "pages",
  "glossary",
  "team",
  "collaboration",
  "structural",
  "bug-report",
  "popover",
  "start",
  "project_switcher",
  "release-notes",
  "course",
  "contributions",
  "admin",
] as const;

