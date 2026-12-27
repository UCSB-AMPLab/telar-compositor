/**
 * InlineConfig — inline config editor within the onboarding wizard.
 *
 * Shows essential config fields only: Site Settings (title, language, theme)
 * and Hosting (URL, baseurl). Pre-populated from importResult.configFields.
 * Submits via fetcher with intent="save_config"; a save that fails is said so
 * and keeps what was typed.
 *
 * @version v1.5.8-beta
 */

import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import { useTranslation } from "react-i18next";
import { Button } from "~/components/ui/Button";
import { ThemeSwatches, type ThemeOption } from "~/components/features/config/ThemeSwatches";

interface InlineConfigProps {
  configFields: Record<string, unknown>;
  projectId: number;
  themes: ThemeOption[];
  onSaved: () => void;
  className?: string;
}

export function InlineConfig({ configFields, projectId, themes, onSaved, className = "" }: InlineConfigProps) {
  const { t } = useTranslation("onboarding");
  const fetcher = useFetcher<{ saved?: boolean }>();

  const [title, setTitle] = useState(String(configFields.title ?? ""));
  const [lang, setLang] = useState(String(configFields.lang ?? "en"));
  const [url, setUrl] = useState(String(configFields.url ?? ""));
  const [baseurl, setBaseurl] = useState(String(configFields.baseurl ?? ""));

  const [requestFailed, setRequestFailed] = useState(false);
  const isSaving = fetcher.state !== "idle";
  const saveFailed = requestFailed || (!isSaving && fetcher.data?.saved === false);

  // Reported from an effect, once per save: onSaved submits a request, and a
  // request made while rendering starts the next render, which would make it again.
  const saved = !isSaving && fetcher.data?.saved === true;
  useEffect(() => {
    if (saved) onSaved();
  }, [saved]);

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    formData.set("intent", "save_config");
    formData.set("project_id", String(projectId));
    formData.set("title", title);
    formData.set("lang", lang);
    formData.set("url", url);
    formData.set("baseurl", baseurl);
    setRequestFailed(false);
    fetcher.submit(formData, { method: "post", action: "/onboarding" }).catch(() => setRequestFailed(true));
  };

  return (
    <div className={`border-t border-gray-100 pt-6 mt-6 ${className}`}>
      <h3 className="font-heading font-semibold text-base text-charcoal mb-4">
        {t("inline_config.heading")}
      </h3>

      <form onSubmit={handleSubmit} className="space-y-5">
        {/* Site Settings section */}
        <div className="bg-cream rounded-lg p-4 space-y-4">
          {/* Title */}
          <div>
            <label className="block text-sm font-body font-medium text-charcoal mb-1">
              {t("inline_config.site_title")}
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-body text-charcoal"
            />
          </div>

          {/* Language */}
          <div>
            <label className="block text-sm font-body font-medium text-charcoal mb-1">
              {t("inline_config.language")}
            </label>
            <select
              value={lang}
              onChange={(e) => setLang(e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-body text-charcoal bg-white"
            >
              <option value="en">English</option>
              <option value="es">Español</option>
            </select>
          </div>

          {/* Theme */}
          <div>
            <label className="block text-sm font-body font-medium text-charcoal mb-2">
              {t("inline_config.theme")}
            </label>
            <ThemeSwatches name="theme" value={String(configFields.theme ?? "")} themes={themes} />
          </div>
        </div>

        {/* Hosting section */}
        <div className="bg-cream rounded-lg p-4 space-y-4">
          {/* URL */}
          <div>
            <label className="block text-sm font-body font-medium text-charcoal mb-1">
              {t("inline_config.url")}
            </label>
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-body text-charcoal placeholder-gray-400"
            />
            <p className="text-xs font-body text-gray-400 mt-1">
              {t("inline_url_help")}
            </p>
          </div>

          {/* Base URL */}
          <div>
            <label className="block text-sm font-body font-medium text-charcoal mb-1">
              {t("inline_config.baseurl")}
            </label>
            <input
              type="text"
              value={baseurl}
              onChange={(e) => setBaseurl(e.target.value)}
              placeholder="/my-repo"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-body text-charcoal placeholder-gray-400"
            />
            <p className="text-xs font-body text-gray-400 mt-1">
              {t("inline_config.baseurl_help")}
            </p>
          </div>
        </div>

        {saveFailed && (
          <p role="alert" className="font-body text-sm text-red-700">
            {t("step_done.continue_failed")}
          </p>
        )}

        <div className="flex justify-end">
          <Button type="submit" variant="primary" loading={isSaving}>
            {t("inline_config.save")}
          </Button>
        </div>
      </form>
    </div>
  );
}
