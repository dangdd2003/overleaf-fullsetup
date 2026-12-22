import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useActionNotice } from "@/shared/hooks/use-auto-dismiss";
import { useState, useRef } from "react";
import {
  OLModal,
  OLModalHeader,
  OLModalTitle,
  OLModalBody,
  OLModalFooter,
} from "@/shared/components/ol/ol-modal";
import OLButton from "@/shared/components/ol/ol-button";
import OLForm from "@/shared/components/ol/ol-form";
import OLFormGroup from "@/shared/components/ol/ol-form-group";
import OLFormLabel from "@/shared/components/ol/ol-form-label";
import OLFormControl from "@/shared/components/ol/ol-form-control";
import OLFormCheckbox from "@/shared/components/ol/ol-form-checkbox";
import { ActionIcon, AdminBadge, AdminTable, RowActions } from "@/shared/components/admin-panel";
import OLTooltip from "@/shared/components/ol/ol-tooltip";
import OLRow from "@/shared/components/ol/ol-row";
import OLCol from "@/shared/components/ol/ol-col";
import Notification from "@/shared/components/notification";
import MaterialIcon from "@/shared/components/material-icon";
import { postJSON } from "@/infrastructure/fetch-json";
import { copyTextToClipboard } from "../utils/clipboard";

export interface CreateUsersModalProps {
  show: boolean;
  onHide: () => void;
  onSuccess: (msg?: string) => void;
  // whether LDAP, SAML or OIDC is enabled, which the SSO-only option needs
  ssoEnabled?: boolean;
}

interface BulkUserRow {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  password: string;
  isAdmin: boolean;
  ssoOnly: boolean;
  sendActivation: boolean;
}

interface BulkCreateResult {
  success: boolean;
  summary: {
    total: number;
    createdCount: number;
    skippedCount: number;
    failedCount: number;
  };
  created: Array<{
    _id: string;
    email: string;
    first_name?: string;
    last_name?: string;
    isAdmin?: boolean;
    passwordSet?: boolean;
    setupUrl?: string | null;
    emailSent?: boolean;
  }>;
  skipped: Array<{
    email: string;
    reason: string;
  }>;
  failed: Array<{
    email: string;
    reason: string;
  }>;
}

function createEmptyRow(): BulkUserRow {
  return {
    id: Math.random().toString(36).substring(2, 9),
    email: "",
    first_name: "",
    last_name: "",
    password: "",
    isAdmin: false,
    ssoOnly: false,
    sendActivation: false,
  };
}

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function escapeCSV(val: unknown): string {
  const str = val === undefined || val === null ? "" : String(val);
  const safe = CSV_FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}


// The server's reason codes, named as the registration form names them
function reasonLabel(reason: string, t: TFunction): string {
  switch (reason) {
    case "invalid_email":
      return t("invalid_email", "An email address is invalid");
    case "email_already_exists":
      return t("email_already_registered", "This email address is already associated with a different account.");
    case "contains_email":
      return t("invalid_password_contains_email", "Password cannot contain parts of email address.");
    case "too_similar":
      return t("invalid_password_too_similar", "Password is too similar to parts of email address.");
    case "invalid_character":
      return t("invalid_password_invalid_character", "Password contains an invalid character.");
    case "not_set":
      return t("invalid_password_not_set", "Password is required.");
    case "too_short":
    case "too_long":
    case "invalid_password":
      return t("invalid_password", "Invalid Password.");
    default:
      return reason;
  }
}

export default function CreateUsersModal({
  show,
  onHide,
  onSuccess,
  ssoEnabled = false,
}: CreateUsersModalProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"single" | "bulk">("single");

  // Single User State
  const [singleEmail, setSingleEmail] = useState("");
  const [singleFirstName, setSingleFirstName] = useState("");
  const [singleLastName, setSingleLastName] = useState("");
  const [singlePassword, setSinglePassword] = useState("");
  const [singleIsAdmin, setSingleIsAdmin] = useState(false);
  const [singleSsoOnly, setSingleSsoOnly] = useState(false);
  const [singleSendActivation, setSingleSendActivation] = useState(false);

  // Bulk State
  const [bulkRows, setBulkRows] = useState<BulkUserRow[]>([createEmptyRow()]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Submission & Result State
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useActionNotice();
  const [result, setResult] = useState<BulkCreateResult | null>(null);
  const [copiedMap, setCopiedMap] = useState<Record<string, boolean>>({});

  function handleReset() {
    setTab("single");
    setSingleEmail("");
    setSingleFirstName("");
    setSingleLastName("");
    setSinglePassword("");
    setSingleIsAdmin(false);
    setSingleSsoOnly(false);
    setSingleSendActivation(false);
    setBulkRows([createEmptyRow()]);
    setIsSubmitting(false);
    setError(null);
    setActionError(null);
    setResult(null);
    setCopiedMap({});
  }

  function handleClose() {
    handleReset();
    onHide();
  }

  function handleDone() {
    const createdCount = result?.summary?.createdCount ?? 0;
    const msg =
      createdCount > 0
        ? createdCount === 1
          ? t(
              "admin_created_users_success_one",
              "Successfully created 1 user account.",
            )
          : t(
              "admin_created_users_success_other",
              "Successfully created __count__ user accounts.",
              { count: createdCount },
            )
        : undefined;
    handleReset();
    onSuccess(msg);
  }

  // Row management for bulk mode
  function handleAddRow() {
    setBulkRows((prev) => [...prev, createEmptyRow()]);
  }

  function handleDeleteRow(id: string) {
    setBulkRows((prev) =>
      prev.length > 1 ? prev.filter((r) => r.id !== id) : prev,
    );
  }

  function handleUpdateRow(
    id: string,
    field: keyof BulkUserRow,
    value: string | boolean,
  ) {
    setBulkRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    );
  }

  // CSV parsing
  function parseCSV(text: string): BulkUserRow[] {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length === 0) return [];

    function splitCSVLine(line: string): string[] {
      const parts: string[] = [];
      let cur = "";
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (char === "," && !inQuotes) {
          parts.push(cur.trim());
          cur = "";
        } else {
          cur += char;
        }
      }
      parts.push(cur.trim());
      return parts;
    }

    const firstRow = splitCSVLine(lines[0]);
    const lowerFirstRow = firstRow.map((h) =>
      h.toLowerCase().replace(/[\s_-]/g, ""),
    );

    let hasHeader = false;
    let emailIdx = -1;
    let firstIdx = -1;
    let lastIdx = -1;
    let passIdx = -1;
    let adminIdx = -1;

    if (lowerFirstRow.some((h) => h.includes("email"))) {
      hasHeader = true;
      lowerFirstRow.forEach((h, idx) => {
        if (h === "email" || h.includes("email")) emailIdx = idx;
        else if (h === "firstname" || h === "first") firstIdx = idx;
        else if (h === "lastname" || h === "last") lastIdx = idx;
        else if (h === "password" || h === "pass") passIdx = idx;
        else if (h === "isadmin" || h === "admin") adminIdx = idx;
      });
    }

    const dataLines = hasHeader ? lines.slice(1) : lines;
    const parsed: BulkUserRow[] = [];

    for (const line of dataLines) {
      const cols = splitCSVLine(line);
      if (cols.every((c) => !c)) continue;

      let email = "";
      let firstName = "";
      let lastName = "";
      let password = "";
      let isAdmin = false;

      if (hasHeader) {
        if (emailIdx !== -1 && cols[emailIdx]) email = cols[emailIdx];
        if (firstIdx !== -1 && cols[firstIdx]) firstName = cols[firstIdx];
        if (lastIdx !== -1 && cols[lastIdx]) lastName = cols[lastIdx];
        if (passIdx !== -1 && cols[passIdx]) password = cols[passIdx];
        if (adminIdx !== -1 && cols[adminIdx]) {
          const val = cols[adminIdx].toLowerCase();
          isAdmin =
            val === "true" || val === "1" || val === "yes" || val === "y";
        }
      } else {
        email = cols[0] || "";
        firstName = cols[1] || "";
        lastName = cols[2] || "";
        password = cols[3] || "";
        if (cols[4]) {
          const val = cols[4].toLowerCase();
          isAdmin =
            val === "true" || val === "1" || val === "yes" || val === "y";
        }
      }

      if (email || firstName || lastName) {
        parsed.push({
          id: Math.random().toString(36).substring(2, 9),
          email,
          first_name: firstName,
          last_name: lastName,
          password,
          isAdmin,
          ssoOnly: false,
          sendActivation: false,
        });
      }
    }

    return parsed;
  }

  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (evt) => {
      const text = (evt.target?.result as string) || "";
      const rows = parseCSV(text);
      if (rows.length > 0) {
        setBulkRows((prev) =>
          prev.length === 1 && !prev[0].email.trim()
            ? rows
            : [...prev, ...rows],
        );
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    };
    reader.readAsText(file);
  }

  // Submit Handler
  async function handleSubmit(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setActionError(null);
    setError(null);

    let usersToSubmit: Array<{
      email: string;
      first_name?: string;
      last_name?: string;
      password?: string;
      isAdmin?: boolean;
      ssoOnly?: boolean;
      sendActivation?: boolean;
    }>;

    if (tab === "single") {
      const emailTrimmed = singleEmail.trim();
      if (!emailTrimmed) {
        setError(
          t(
            "admin_provide_valid_email",
            "Please provide a valid email address.",
          ),
        );
        return;
      }
      usersToSubmit = [
        {
          email: emailTrimmed,
          first_name: singleFirstName.trim(),
          last_name: singleLastName.trim(),
          password: singleSsoOnly ? "" : singlePassword.trim(),
          isAdmin: singleIsAdmin,
          ssoOnly: singleSsoOnly,
          sendActivation: singleSendActivation,
        },
      ];
    } else {
      const validRows = bulkRows
        .map((r) => ({
          email: r.email.trim(),
          first_name: r.first_name.trim(),
          last_name: r.last_name.trim(),
          password: r.ssoOnly ? "" : r.password.trim(),
          isAdmin: Boolean(r.isAdmin),
          ssoOnly: Boolean(r.ssoOnly),
          sendActivation: Boolean(r.sendActivation),
        }))
        .filter((r) => r.email.length > 0);

      if (validRows.length === 0) {
        setError(
          t(
            "admin_enter_at_least_one_user",
            "Please enter at least one user with a valid email address.",
          ),
        );
        return;
      }
      usersToSubmit = validRows;
    }

    setIsSubmitting(true);

    try {
      const res = await postJSON<BulkCreateResult & { error?: string }>(
        "/admin/users/api/users/bulk-create",
        {
          body: { users: usersToSubmit },
        },
      );

      if (res.error) {
        setActionError(res.error);
      } else {
        setResult(res);
      }
    } catch (err: any) {
      setActionError(
        err?.message ||
          t("admin_create_users_failed", "Failed to create users"),
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  // Copy Link Handler
  function handleCopySetupUrl(url: string, key: string) {
    copyTextToClipboard(url);
    setCopiedMap((prev) => ({ ...prev, [key]: true }));
    setTimeout(() => {
      setCopiedMap((prev) => ({ ...prev, [key]: false }));
    }, 3000);
  }

  // Export Results as CSV
  function handleExportResultsCSV() {
    if (!result) return;

    const rows: string[][] = [
      [
        t("email", "Email"),
        t("first_name", "First Name"),
        t("last_name", "Last Name"),
        t("admin_menu_label", "Admin"),
        t("status", "Status"),
        t("admin_setup_url", "Setup URL"),
      ],
    ];

    for (const u of result.created) {
      rows.push([
        u.email,
        u.first_name || "",
        u.last_name || "",
        u.isAdmin ? "true" : "false",
        t("admin_csv_status_created", "Created"),
        u.setupUrl || t("admin_csv_password_set", "Password Set"),
      ]);
    }

    for (const s of result.skipped) {
      rows.push([
        s.email,
        "",
        "",
        "false",
        t("admin_csv_status_skipped", "Skipped (__reason__)", {
          reason: reasonLabel(s.reason, t),
        }),
        "",
      ]);
    }

    for (const f of result.failed) {
      rows.push([
        f.email,
        "",
        "",
        "false",
        t("admin_csv_status_failed", "Failed (__reason__)", {
          reason: reasonLabel(f.reason, t),
        }),
        "",
      ]);
    }

    const csvContent =
      "\uFEFF" + rows.map((row) => row.map(escapeCSV).join(",")).join("\r\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute(
      "download",
      `created_users_${new Date().toISOString().slice(0, 10)}.csv`,
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return (
    <OLModal show={show} onHide={handleClose} size="lg" className="admin-create-users-modal">
      <OLModalHeader closeButton>
        <OLModalTitle>
          {result
            ? t("admin_user_creation_summary", "User Creation Summary")
            : t("admin_add_new_users_title", "Add New Users")}
        </OLModalTitle>
      </OLModalHeader>

      <OLModalBody>
        {actionError ? (
          <Notification type="error" content={actionError} className="mb-3" />
        ) : null}
        {error ? (
          <Notification type="error" content={error} className="mb-3" />
        ) : null}

        {result ? (
          /* ================= Summary / Result View ================= */
          <div>
            <div className="d-flex align-items-center gap-2 mb-3 flex-wrap">
              <AdminBadge variant="positive">
                {t("admin_created_count", "Created: __count__", {
                  count: result.summary.createdCount,
                })}
              </AdminBadge>
              <AdminBadge variant="warning">
                {t(
                  "admin_skipped_count",
                  "Skipped (Already exists): __count__",
                  { count: result.summary.skippedCount },
                )}
              </AdminBadge>
              {result.summary.failedCount > 0 ? (
                <AdminBadge variant="danger">
                  {t("admin_failed_count", "Failed: __count__", {
                    count: result.summary.failedCount,
                  })}
                </AdminBadge>
              ) : null}
            </div>

            {result.created.length > 0 ? (
              <div className="mb-4">
                <h6 className="fw-bold mb-2">
                  {t("admin_created_accounts", "Created Accounts")}
                </h6>
                <div className="admin-panel-modal-list">
                  <AdminTable label={t("admin_created_accounts", "Created Accounts")}>
                    <thead className="admin-panel-sticky-head">
                      <tr>
                        <th scope="col">{t("email", "Email")}</th>
                        <th scope="col" className="d-none d-md-table-cell">{t("name", "Name")}</th>
                        <th scope="col" className="d-none d-md-table-cell">{t("role", "Role")}</th>
                        <th scope="col">
                          {t("admin_status_setup_url", "Status / Setup URL")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.created.map((u) => {
                        const fullName = [u.first_name, u.last_name]
                          .filter(Boolean)
                          .join(" ");
                        const itemKey = u._id || u.email;
                        const isCopied = Boolean(copiedMap[itemKey]);

                        return (
                          <tr key={itemKey}>
                            <td className="admin-panel-cell-user admin-panel-mobile-identity admin-panel-cell-break">
                              <div className="fw-bold">{u.email}</div>
                              <div className="d-md-none admin-panel-secondary">
                                <div>{fullName || "—"}</div>
                                <AdminBadge variant={u.isAdmin ? "info" : undefined}>
                                  {u.isAdmin ? t("admin_menu_label", "Admin") : t("admin_status_user", "User")}
                                </AdminBadge>
                              </div>
                            </td>
                            <td className="d-none d-md-table-cell admin-panel-cell-break">{fullName || "—"}</td>
                            <td className="d-none d-md-table-cell">
                              {u.isAdmin ? (
                                <AdminBadge variant="info">
                                  {t("admin_menu_label", "Admin")}
                                </AdminBadge>
                              ) : (
                                <AdminBadge>
                                  {t("admin_status_user", "User")}
                                </AdminBadge>
                              )}
                            </td>
                            <td>
                              {u.emailSent ? (
                                <AdminBadge variant="positive">
                                  {t(
                                    "admin_activation_email_sent",
                                    "Activation email sent",
                                  )}
                                </AdminBadge>
                              ) : u.setupUrl ? (
                                <div
                                  className="git-bridge-copy my-1 d-flex align-items-center justify-content-between"
                                  style={{ margin: 0, padding: "4px 8px" }}
                                >
                                  <OLTooltip
                                    id={`created-setup-url-${itemKey}`}
                                    description={u.setupUrl}
                                  >
                                    <code
                                      tabIndex={0}
                                      className="small admin-panel-cell-break"
                                      style={{
                                        minWidth: 0,
                                        flex: "1 1 auto",
                                        display: "inline-block",
                                      }}
                                    >
                                      {u.setupUrl}
                                    </code>
                                  </OLTooltip>
                                  <OLButton
                                    variant="secondary"
                                    size="sm"
                                    style={{ minWidth: "78px", flexShrink: 0 }}
                                    onClick={() =>
                                      handleCopySetupUrl(u.setupUrl!, itemKey)
                                    }
                                    aria-label={
                                      isCopied
                                        ? t("copied", "Copied")
                                        : t("copy", "Copy")
                                    }
                                  >
                                    {isCopied
                                      ? t("copied", "Copied")
                                      : t("copy", "Copy")}
                                  </OLButton>
                                </div>
                              ) : u.passwordSet === false ? (
                                <AdminBadge>
                                  {t("admin_created_sso_only", "SSO only")}
                                </AdminBadge>
                              ) : (
                                <AdminBadge variant="positive">
                                  {t(
                                    "admin_password_configured",
                                    "Password Configured",
                                  )}
                                </AdminBadge>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </AdminTable>
                </div>
              </div>
            ) : null}

            {result.skipped.length > 0 ? (
              <div className="mb-3">
                <h6 className="fw-bold mb-2 text-warning">
                  {t(
                    "admin_skipped_accounts",
                    "Skipped Accounts (Already exist)",
                  )}
                </h6>
                <ul className="list-group list-group-flush border rounded mb-0">
                  {result.skipped.map((s, idx) => (
                    <li
                      key={idx}
                      className="list-group-item d-flex flex-wrap gap-2 justify-content-between align-items-center py-2 admin-panel-cell-break"
                    >
                      <span className="fw-semibold">{s.email}</span>
                      <small className="text-muted">{reasonLabel(s.reason, t)}</small>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {result.failed.length > 0 ? (
              <div className="mb-3">
                <h6 className="fw-bold mb-2 text-danger">
                  {t("admin_failed_accounts", "Failed Accounts")}
                </h6>
                <ul className="list-group list-group-flush border rounded mb-0">
                  {result.failed.map((f, idx) => (
                    <li
                      key={idx}
                      className="list-group-item d-flex flex-wrap gap-2 justify-content-between align-items-center py-2 admin-panel-cell-break text-danger"
                    >
                      <span>{f.email}</span>
                      <small>{reasonLabel(f.reason, t)}</small>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : (
          /* ================= Input Form View ================= */
          <div>
            <div className="ol-tabs mb-3">
              <div className="nav-tabs-container">
                <ul className="nav nav-tabs align-left" role="tablist">
                  <li role="presentation">
                    <button
                      type="button"
                      role="tab"
                      className={`nav-link ${tab === "single" ? "active" : ""} d-inline-flex align-items-center gap-2`}
                      aria-selected={tab === "single"}
                      onClick={() => setTab("single")}
                    >
                      <MaterialIcon type="person" />
                      <span>{t("admin_single_user_tab", "Single User")}</span>
                    </button>
                  </li>
                  <li role="presentation">
                    <button
                      type="button"
                      role="tab"
                      className={`nav-link ${tab === "bulk" ? "active" : ""} d-inline-flex align-items-center gap-2`}
                      aria-selected={tab === "bulk"}
                      onClick={() => setTab("bulk")}
                    >
                      <MaterialIcon type="group" />
                      <span>
                        {t("admin_bulk_csv_import_tab", "Bulk & CSV Import")}
                      </span>
                    </button>
                  </li>
                </ul>
              </div>
            </div>

            {tab === "single" ? (
              <OLForm onSubmit={handleSubmit}>
                <OLFormGroup className="mb-3">
                  <OLFormLabel htmlFor="single-user-email">
                    {t("email_address", "Email Address")}{" "}
                    <span className="text-danger">*</span>
                  </OLFormLabel>
                  <OLFormControl
                    id="single-user-email"
                    type="email"
                    placeholder="user@example.com"
                    value={singleEmail}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSingleEmail(e.target.value)
                    }
                    required
                  />
                </OLFormGroup>

                <OLRow className="g-3 mb-3">
                  <OLCol md={6}>
                    <OLFormGroup>
                      <OLFormLabel htmlFor="single-first-name">
                        {t("first_name", "First Name")}
                      </OLFormLabel>
                      <OLFormControl
                        id="single-first-name"
                        type="text"
                        placeholder={t(
                          "admin_first_name_placeholder",
                          "First name",
                        )}
                        value={singleFirstName}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setSingleFirstName(e.target.value)
                        }
                      />
                    </OLFormGroup>
                  </OLCol>
                  <OLCol md={6}>
                    <OLFormGroup>
                      <OLFormLabel htmlFor="single-last-name">
                        {t("last_name", "Last Name")}
                      </OLFormLabel>
                      <OLFormControl
                        id="single-last-name"
                        type="text"
                        placeholder={t(
                          "admin_last_name_placeholder",
                          "Last name",
                        )}
                        value={singleLastName}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setSingleLastName(e.target.value)
                        }
                      />
                    </OLFormGroup>
                  </OLCol>
                </OLRow>

                <OLFormGroup className="mb-3">
                  <OLFormLabel htmlFor="single-password">
                    {t("admin_password_optional", "Password (Optional)")}
                  </OLFormLabel>
                  <OLFormControl
                    id="single-password"
                    type="password"
                    placeholder={t(
                      "admin_password_optional_placeholder",
                      "Leave blank to generate a 7-day password setup link",
                    )}
                    value={singlePassword}
                    disabled={singleSsoOnly}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSinglePassword(e.target.value)
                    }
                  />
                  <small className="form-text text-muted d-block mt-1">
                    {t(
                      "admin_password_optional_help",
                      "If password is provided, user can log in immediately. If left blank, a 7-day password setup link is generated.",
                    )}
                  </small>
                </OLFormGroup>

                <div className="mb-3">
                  {ssoEnabled ? (
                  <>
                  <OLFormCheckbox
                    id="single-sso-only"
                    type="checkbox"
                    label={t("admin_sso_only", "SSO only (no password)")}
                    checked={singleSsoOnly}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSingleSsoOnly(e.target.checked)
                    }
                  />
                  <small className="text-muted d-block mb-2">
                    {t(
                      "admin_sso_only_help",
                      "The account signs in only through SSO. No password or setup link is created.",
                    )}
                  </small>
                  </>
                  ) : null}
                  <OLFormCheckbox
                    id="single-send-activation"
                    type="checkbox"
                    label={t(
                      "admin_send_activation_email",
                      "Send activation email",
                    )}
                    checked={singleSendActivation}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSingleSendActivation(e.target.checked)
                    }
                  />
                  <small className="text-muted d-block mb-3">
                    {t(
                      "admin_send_activation_help",
                      "Emails the user a 7-day activation link.",
                    )}
                  </small>
                </div>

                <div className="mb-3">
                  <OLFormCheckbox
                    id="single-is-admin"
                    type="checkbox"
                    label={t(
                      "admin_grant_site_admin_privileges",
                      "Grant Site Administrator Privileges",
                    )}
                    checked={singleIsAdmin}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setSingleIsAdmin(e.target.checked)
                    }
                  />
                  <small className="text-muted d-block mt-1">
                    {t(
                      "admin_site_admin_short_description",
                      "Site administrators have complete administrative control over all projects and users.",
                    )}
                  </small>
                </div>
              </OLForm>
            ) : (
              <div>
                <div className="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
                  <div>
                    <p className="text-muted small mb-0">
                      {t(
                        "admin_bulk_csv_instructions",
                        "Enter users below or import a .csv file (headers: email, first_name, last_name, password, isAdmin).",
                      )}
                    </p>
                  </div>
                  <div className="d-flex flex-wrap align-items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,text/csv"
                      className="d-none"
                      onChange={handleFileUpload}
                    />
                    <OLButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      leadingIcon="upload"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {t("admin_import_csv", "Import CSV")}
                    </OLButton>
                    <OLButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      leadingIcon="add"
                      onClick={handleAddRow}
                    >
                      {t("admin_add_row", "Add Row")}
                    </OLButton>
                  </div>
                </div>

                <div className="admin-panel-modal-list mb-3">
                  <AdminTable>
                    <thead className="admin-panel-sticky-head">
                      <tr>
                        <th style={{ minWidth: "160px" }}>
                          {t("email", "Email")}{" "}
                          <span className="text-danger">*</span>
                        </th>
                        <th style={{ minWidth: "100px" }}>
                          {t("first_name", "First Name")}
                        </th>
                        <th style={{ minWidth: "100px" }}>
                          {t("last_name", "Last Name")}
                        </th>
                        <th style={{ minWidth: "110px" }}>
                          {t("password", "Password")}
                        </th>
                        {ssoEnabled ? (
                        <th style={{ width: "70px" }} className="text-center">
                          {t("admin_sso_only", "SSO only")}
                        </th>
                        ) : null}
                        <th style={{ width: "90px" }} className="text-center">
                          {t("admin_send_activation_email", "Send activation email")}
                        </th>
                        <th style={{ width: "70px" }} className="text-center">
                          {t("admin_menu_label", "Admin")}
                        </th>
                        <th style={{ width: "40px" }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {bulkRows.map((row, idx) => (
                        <tr key={row.id}>
                          <td>
                            <OLFormControl
                              size="sm"
                              type="email"
                              placeholder="user@example.com"
                              value={row.email}
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                handleUpdateRow(row.id, "email", e.target.value)
                              }
                              required={idx === 0}
                            />
                          </td>
                          <td>
                            <OLFormControl
                              size="sm"
                              type="text"
                              placeholder={t("admin_first_short", "First")}
                              value={row.first_name}
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                handleUpdateRow(
                                  row.id,
                                  "first_name",
                                  e.target.value,
                                )
                              }
                            />
                          </td>
                          <td>
                            <OLFormControl
                              size="sm"
                              type="text"
                              placeholder={t("admin_last_short", "Last")}
                              value={row.last_name}
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                handleUpdateRow(
                                  row.id,
                                  "last_name",
                                  e.target.value,
                                )
                              }
                            />
                          </td>
                          <td>
                            <OLFormControl
                              size="sm"
                              type="password"
                              placeholder={t("admin_optional", "Optional")}
                              value={row.password}
                              disabled={row.ssoOnly}
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                handleUpdateRow(
                                  row.id,
                                  "password",
                                  e.target.value,
                                )
                              }
                            />
                          </td>
                          {ssoEnabled ? (
                          <td className="text-center">
                            <input
                              type="checkbox"
                              className="form-check-input"
                              checked={row.ssoOnly}
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                handleUpdateRow(
                                  row.id,
                                  "ssoOnly",
                                  e.target.checked,
                                )
                              }
                            />
                          </td>
                          ) : null}
                          <td className="text-center">
                            <input
                              type="checkbox"
                              className="form-check-input"
                              checked={row.sendActivation}
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                handleUpdateRow(
                                  row.id,
                                  "sendActivation",
                                  e.target.checked,
                                )
                              }
                            />
                          </td>
                          <td className="text-center">
                            <input
                              type="checkbox"
                              className="form-check-input"
                              checked={row.isAdmin}
                              onChange={(
                                e: React.ChangeEvent<HTMLInputElement>,
                              ) =>
                                handleUpdateRow(
                                  row.id,
                                  "isAdmin",
                                  e.target.checked,
                                )
                              }
                            />
                          </td>
                          <td className="admin-panel-cell-actions">
                            <RowActions>
                              <ActionIcon
                                id={`delete-row-${row.id}`}
                                icon="delete"
                                label={t("admin_delete_row", "Delete row")}
                                danger
                                onClick={() => handleDeleteRow(row.id)}
                                disabled={bulkRows.length <= 1}
                              />
                            </RowActions>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </AdminTable>
                </div>
              </div>
            )}
          </div>
        )}
      </OLModalBody>

      <OLModalFooter>
        {result ? (
          <div className="d-flex justify-content-between align-items-center w-100 flex-wrap gap-2">
            <OLButton
              variant="secondary"
              leadingIcon="download"
              onClick={handleExportResultsCSV}
            >
              {t("admin_export_results_csv", "Export Results as CSV")}
            </OLButton>
            <OLButton variant="primary" onClick={handleDone}>
              {t("admin_done_close", "Done / Close")}
            </OLButton>
          </div>
        ) : (
          <>
            <OLButton
              variant="secondary"
              onClick={handleClose}
              disabled={isSubmitting}
            >
              {t("cancel", "Cancel")}
            </OLButton>
            <OLButton
              variant="primary"
              onClick={() => handleSubmit()}
              isLoading={isSubmitting}
              loadingLabel={t("admin_creating", "Creating...")}
            >
              {tab === "single"
                ? t("admin_create_user", "Create User")
                : t("admin_create_users", "Create Users")}
            </OLButton>
          </>
        )}
      </OLModalFooter>
    </OLModal>
  );
}
