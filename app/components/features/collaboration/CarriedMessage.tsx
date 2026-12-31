/**
 * Shows the message that the page before this one left: the site the person
 * had open was deleted, or is no longer theirs to open. It stays until the
 * person closes it, since they did not ask to be brought here.
 *
 * The sign-in page drops it: a suspended person reads the reason there, and
 * whoever signs in next may be someone else.
 *
 * @version v1.6.0-beta
 */

import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "~/hooks/use-toast";
import { takeCarriedMessage } from "~/lib/carried-message";

export function CarriedMessage() {
  const { t } = useTranslation("account");
  const { showToast } = useToast();
  useEffect(() => {
    const key = takeCarriedMessage();
    if (key && window.location.pathname !== "/signin") showToast({ message: t(key), type: "warning", autoDismissMs: null, critical: true });
  }, [showToast, t]);
  return null;
}
