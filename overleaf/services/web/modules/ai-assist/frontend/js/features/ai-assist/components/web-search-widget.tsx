import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Globe } from "@phosphor-icons/react";
import OLButton from "@/shared/components/ol/ol-button";
import LinkingStatus from "@/features/settings/components/linking/status";
import WebSearchForm from "./web-search-form";
import type { MultiWebSearchSettings } from "../providers/types";
import { webSearchStatusSummary } from "./web-search-status-summary";
import {
  clearWebSearchSettings,
  isServerWebSearchAvailable,
  readWebSearchSettings,
  writeWebSearchSettings,
} from "../provider-store";

function WebSearchStatus({
  lead,
  providers,
  notes,
  configured,
}: {
  lead: string;
  providers: string[];
  notes: string[];
  configured: boolean;
}) {
  return (
    <div className="web-search-status">
      <p>
        {configured ? (
          <LinkingStatus status="success" description={lead} />
        ) : (
          <span className="small">{lead}</span>
        )}
      </p>
      <ul className="small">
        {providers.map((provider) => (
          <li key={provider}>{provider}</li>
        ))}
      </ul>
      {notes.map((note) => (
        <p key={note} className="small">
          {note}
        </p>
      ))}
    </div>
  );
}

export default function WebSearchWidget() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<MultiWebSearchSettings | null>(null);
  const [editing, setEditing] = useState(false);
  const serverAvailable = isServerWebSearchAvailable();

  useEffect(() => {
    setSettings(readWebSearchSettings());
    const onSearchChanged = () => setSettings(readWebSearchSettings());
    window.addEventListener("aiAssist:webSearchChanged", onSearchChanged);
    return () => {
      window.removeEventListener("aiAssist:webSearchChanged", onSearchChanged);
    };
  }, []);

  const save = useCallback((values: MultiWebSearchSettings) => {
    writeWebSearchSettings(values);
    setSettings(values);
    setEditing(false);
  }, []);

  const disable = useCallback(() => {
    const disabledSettings: MultiWebSearchSettings = {
      sourceMode: "disabled",
      providers: {},
    };
    writeWebSearchSettings(disabledSettings);
    setSettings(disabledSettings);
  }, []);

  const useServerSearch = useCallback(() => {
    const serverSettings: MultiWebSearchSettings = {
      sourceMode: "server",
      providers: {},
    };
    writeWebSearchSettings(serverSettings);
    setSettings(serverSettings);
  }, []);

  const remove = useCallback(() => {
    clearWebSearchSettings();
    setSettings(readWebSearchSettings());
  }, []);

  const isDisabled = settings?.sourceMode === "disabled";
  const isServer = settings?.sourceMode === "server";
  const isCustom = settings?.sourceMode === "custom";

  return (
    <div
      className="settings-widget-container"
      data-testid="web-search-settings"
    >
      <div className="linking-icon-fixed-position">
        <Globe size={40} aria-hidden="true" />
      </div>
      <div className="description-container">
        <div className="title-row">
          <h4 id="ai-web-search">
            {t("ai_assist_web_search_title", "Web search")}
          </h4>
        </div>
        <p className="small">
          {t(
            "ai_assist_web_search_description",
            "Enables the AI assistant to fetch the latest data, information and documentation.",
          )}
        </p>
        {settings && !editing && !isDisabled ? (
          <WebSearchStatus {...webSearchStatusSummary(settings, t)} />
        ) : null}
        {editing ? (
          <WebSearchForm
            initial={settings ?? undefined}
            onSave={save}
            onCancel={() => setEditing(false)}
          />
        ) : null}
      </div>
      <div>
        {editing ? null : settings && !isDisabled ? (
          <div className="d-flex gap-2">
            <OLButton
              variant="secondary"
              onClick={() => setEditing(true)}
              aria-label={
                isServer
                  ? t(
                      "ai_assist_web_search_customize_aria",
                      "Customize web search",
                    )
                  : t("ai_assist_web_search_edit_aria", "Edit web search")
              }
            >
              {isServer
                ? t("ai_assist_web_search_customize", "Customize")
                : t("ai_assist_web_search_edit", "Edit")}
            </OLButton>
            {isCustom ? (
              <OLButton
                variant="secondary"
                onClick={useServerSearch}
                aria-label={t(
                  "ai_assist_web_search_use_server_default_aria",
                  "Use server default web search",
                )}
              >
                {t(
                  "ai_assist_web_search_use_server_default",
                  "Use server default",
                )}
              </OLButton>
            ) : null}
            <OLButton
              variant="danger-ghost"
              onClick={serverAvailable ? disable : remove}
            >
              {serverAvailable
                ? t("ai_assist_web_search_disable", "Disable")
                : t("ai_assist_web_search_remove", "Remove")}
            </OLButton>
          </div>
        ) : isDisabled ? (
          <div className="d-flex gap-2">
            <OLButton
              variant="secondary"
              onClick={
                serverAvailable ? useServerSearch : () => setEditing(true)
              }
              aria-label={t(
                "ai_assist_web_search_enable_aria",
                "Enable web search",
              )}
            >
              {t("ai_assist_web_search_enable", "Enable")}
            </OLButton>
            <OLButton
              variant="secondary"
              onClick={() => setEditing(true)}
              aria-label={t(
                "ai_assist_web_search_configure_custom_aria",
                "Configure custom web search",
              )}
            >
              {t("ai_assist_web_search_customize", "Customize")}
            </OLButton>
          </div>
        ) : (
          <OLButton
            variant="secondary"
            onClick={() => setEditing(true)}
            aria-label={t("ai_assist_web_search_setup_aria", "Set up web search")}
          >
            {t("ai_assist_web_search_setup", "Set up")}
          </OLButton>
        )}
      </div>
    </div>
  );
}
