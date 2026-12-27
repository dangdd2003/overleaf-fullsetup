import { useTranslation } from "react-i18next";
import {
  headersFromText,
  headersToText,
  isBrokenHeader,
  LinesSetting,
  splitHeaderLines,
  splitLines,
} from "./lines-setting";
import { SettingsGroup, webSearchCredentialCount } from "./web-search-settings";
import { McpHeader, McpProviderConfig } from "../providers/types";
import { MASKED_SECRET } from "./admin/types";

export interface DraftMcpConfig {
  /** One address per line. */
  serverUrls: string;
  /** One `Name: value` per line. */
  headers: string;
  /** The Authorization header stands for a saved token that is masked. */
  savedToken?: boolean;
}

const isAuthorization = (header: McpHeader) =>
  header.key.trim().toLowerCase() === "authorization";

export function isSensitiveHeaderKey(key: string): boolean {
  return /^(proxy-)?authorization$|api-?key|token|secret|bearer|password/.test(
    key.trim().toLowerCase()
  );
}

export function draftFromMcp(config?: McpProviderConfig): DraftMcpConfig {
  const headers = (config?.headers ?? []).map((h) => ({ ...h }));
  // A token saved before headers existed becomes its Authorization header,
  // so saving the form does not drop it
  const token = config?.bearerToken?.trim();
  const adopted = Boolean(token) && !headers.some(isAuthorization);
  const savedToken = adopted && token === MASKED_SECRET;
  if (token && adopted) {
    headers.push({
      key: "Authorization",
      value: savedToken || /^bearer\s/i.test(token) ? token : `Bearer ${token}`,
    });
  }

  return {
    serverUrls: (config?.serverUrls ?? []).join("\n"),
    headers: headersToText(headers),
    ...(savedToken ? { savedToken } : {}),
  };
}

export function mcpOptionsFromDraft(
  draft: DraftMcpConfig,
): Pick<McpProviderConfig, "serverUrls" | "headers" | "bearerToken"> {
  const serverUrls = splitLines(draft.serverUrls);
  const written = headersFromText(draft.headers);

  const isSavedToken = (header: McpHeader) =>
    draft.savedToken === true &&
    isAuthorization(header) &&
    header.value === MASKED_SECRET;
  const headers = written.filter((h) => !isBrokenHeader(h) && !isSavedToken(h));

  return {
    serverUrls,
    ...(written.some(isSavedToken) ? { bearerToken: MASKED_SECRET } : {}),
    ...(headers.length > 0 ? { headers } : {}),
  };
}

export default function McpOptions({
  value,
  urlError,
  onChange,
}: {
  value: DraftMcpConfig;
  urlError?: string;
  onChange: (value: DraftMcpConfig) => void;
}) {
  const { t } = useTranslation();

  return (
    <>
      <SettingsGroup title={t("ai_assist_ws_group_instances", "Instances")}>
        <LinesSetting
          id="ai-web-search-mcp-url"
          label={t("ai_assist_ws_instance_urls", "Instance URLs")}
          description={`${t(
            "ai_assist_ws_mcp_urls_desc",
            "The address of each search endpoint. Requests rotate across them.",
          )} ${t("ai_assist_ws_lines_hint", "One per line, or separated by commas.")}`}
          count={webSearchCredentialCount(
            t,
            "mcp",
            splitLines(value.serverUrls).length,
          )}
          text={value.serverUrls}
          placeholder="http://localhost:8000/search"
          error={urlError}
          onChange={(serverUrls) => onChange({ ...value, serverUrls })}
        />
      </SettingsGroup>

      <SettingsGroup
        title={t("ai_assist_ws_group_authentication", "Authentication")}
      >
        <LinesSetting
          id="ai-web-search-mcp-headers"
          label={t("ai_assist_ws_mcp_custom_headers", "Custom headers")}
          description={t(
            "ai_assist_ws_mcp_headers_lines_desc",
            "Sent with each request. Write each one on its own line, with its name, a colon and its value.",
          )}
          text={value.headers}
          placeholder={"Authorization: Bearer ...\nX-API-Key: ..."}
          invalid={headersFromText(value.headers).some(isBrokenHeader)}
          split={splitHeaderLines}
          onChange={(headers) => onChange({ ...value, headers })}
        />
      </SettingsGroup>
    </>
  );
}
