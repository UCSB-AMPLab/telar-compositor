/**
 * DocumentLoadingNote — says why a page's editing controls wait.
 *
 * Until the page's shared document has arrived, a change would be put back by
 * the next save, so the controls that write to it are closed. The line shows
 * only while they are.
 *
 * @version v1.5.8-beta
 */

import { useTranslation } from "react-i18next";
import { useAwaitingDocument } from "~/hooks/use-document-source";

export function DocumentLoadingNote({ className = "" }: { className?: string }) {
  const { t } = useTranslation("common");
  if (!useAwaitingDocument()) return null;
  return (
    <p role="status" className={`font-body text-sm text-gray-500 ${className}`}>
      {t("loading_document")}
    </p>
  );
}
