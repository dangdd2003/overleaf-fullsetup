import { useTranslation } from "react-i18next";
import { GlobalToastGeneratorEntry } from "@/features/ide-react/components/global-toasts";

// Conversions are on by default, so only an admin can have turned them off
const ConversionUnavailableToast = () => {
  const { t } = useTranslation();
  return <span>{t("document_conversion_unavailable_for_account")}</span>;
};

// Shown by use-convert-project.ts when the server refuses an export
const generators: GlobalToastGeneratorEntry[] = [
  {
    key: "pandoc-conversions:unavailable",
    generator: () => ({
      content: <ConversionUnavailableToast />,
      type: "error",
      autoHide: false,
      isDismissible: true,
    }),
  },
];

export default generators;
