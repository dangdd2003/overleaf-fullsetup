import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useState, useEffect, useRef } from "react";
import OLSpinner from "@/shared/components/ol/ol-spinner";
import Notification from "@/shared/components/notification";
import { getJSON } from "@/infrastructure/fetch-json";
import { relativeTime, uiLocale } from "../utils/ui-dates";
import {
  AdminBadge,
  AdminSection,
  AdminTable,
  useCompactTable,
  EmptyRow,
  FilterHeader,
  ListSearch,
  ListFooter,
  ListToolbar,
  type BadgeVariant,
} from "@/shared/components/admin-panel";

export interface AuditLogEntry {
  _id: string;
  userId: string;
  operation: string;
  initiatorId?: string;
  initiator?: { name: string; email: string; deleted?: boolean } | null;
  ipAddress?: string;
  info?: Record<string, any>;
  timestamp?: string | Date;
  createdAt?: string | Date;
}

function getEntryDate(log: AuditLogEntry): Date | null {
  if (log.timestamp) {
    const d = new Date(log.timestamp);
    if (!isNaN(d.getTime())) return d;
  }
  if (log.createdAt) {
    const d = new Date(log.createdAt);
    if (!isNaN(d.getTime())) return d;
  }
  if (log._id && /^[0-9a-fA-F]{24}$/.test(log._id)) {
    const ts = parseInt(log._id.substring(0, 8), 16) * 1000;
    const d = new Date(ts);
    if (!isNaN(d.getTime())) return d;
  }
  return null;
}

export interface AdminUserAuditTrailCardProps {
  userId?: string;
  // the project admin page shows a project's log with the same card
  endpoint?: string;
  title?: string;
  emptyText?: string;
}

const OPERATION_BADGES: Record<
  string,
  { key: string; defaultLabel: string; variant: BadgeVariant }
> = {
  login: { key: "admin_audit_op_login", defaultLabel: "Login", variant: "positive" },
  logout: { key: "admin_audit_op_logout", defaultLabel: "Logout", variant: "neutral" },
  "failed-password-match": {
    key: "admin_audit_op_failed_login",
    defaultLabel: "Failed Login",
    variant: "danger",
  },
  "reset-password": {
    key: "admin_audit_op_password_reset",
    defaultLabel: "Password Reset",
    variant: "warning",
  },
  "update-password": {
    key: "admin_audit_op_password_changed",
    defaultLabel: "Password Changed",
    variant: "warning",
  },
  "must-reset-password-unset": {
    key: "admin_audit_op_reset_flag_cleared",
    defaultLabel: "Reset Flag Cleared",
    variant: "info",
  },
  "add-email": {
    key: "admin_audit_op_email_added",
    defaultLabel: "Email Added",
    variant: "info",
  },
  "add-email-auto-confirmed": {
    key: "admin_audit_op_email_added",
    defaultLabel: "Email Added",
    variant: "info",
  },
  "add-email-via-code": {
    key: "admin_audit_op_email_added",
    defaultLabel: "Email Added",
    variant: "info",
  },
  "request-add-email-code": {
    key: "admin_audit_op_email_code_requested",
    defaultLabel: "Email Code Requested",
    variant: "info",
  },
  "confirm-email": {
    key: "admin_audit_op_email_confirmed",
    defaultLabel: "Email Confirmed",
    variant: "positive",
  },
  "confirm-email-via-code": {
    key: "admin_audit_op_email_confirmed",
    defaultLabel: "Email Confirmed",
    variant: "positive",
  },
  "remove-email": {
    key: "admin_audit_op_email_removed",
    defaultLabel: "Email Removed",
    variant: "warning",
  },
  "change-primary-email": {
    key: "admin_audit_op_primary_email_changed",
    defaultLabel: "Primary Email Changed",
    variant: "info",
  },
  "set-default-email": {
    key: "admin_audit_op_primary_email_changed",
    defaultLabel: "Primary Email Changed",
    variant: "info",
  },
  "migrate-default-email": {
    key: "admin_audit_op_primary_email_migrated",
    defaultLabel: "Primary Email Migrated",
    variant: "info",
  },
  "clear-sessions": {
    key: "admin_audit_op_sessions_cleared",
    defaultLabel: "Sessions Cleared",
    variant: "danger",
  },
  "link-sso": {
    key: "admin_audit_op_sso_linked",
    defaultLabel: "SSO Linked",
    variant: "info",
  },
  "unlink-sso": {
    key: "admin_audit_op_sso_unlinked",
    defaultLabel: "SSO Unlinked",
    variant: "warning",
  },
  "link-github": {
    key: "admin_audit_op_github_linked",
    defaultLabel: "GitHub Linked",
    variant: "info",
  },
  "unlink-github": {
    key: "admin_audit_op_github_unlinked",
    defaultLabel: "GitHub Unlinked",
    variant: "warning",
  },
  "clear-institution-sso-data": {
    key: "admin_audit_op_sso_data_cleared",
    defaultLabel: "SSO Data Cleared",
    variant: "warning",
  },
  "clear-third-party-identifiers": {
    key: "admin_audit_op_identities_cleared",
    defaultLabel: "Identities Cleared",
    variant: "warning",
  },
  "accept-group-invitation": {
    key: "admin_audit_op_group_invite_accepted",
    defaultLabel: "Group Invite Accepted",
    variant: "positive",
  },
  "join-group-subscription": {
    key: "admin_audit_op_joined_group",
    defaultLabel: "Joined Group",
    variant: "positive",
  },
  "leave-group-subscription": {
    key: "admin_audit_op_left_group",
    defaultLabel: "Left Group",
    variant: "warning",
  },
  "remove-from-group-subscription": {
    key: "admin_audit_op_removed_from_group",
    defaultLabel: "Removed From Group",
    variant: "warning",
  },
  "account-suspension": {
    key: "admin_audit_op_account_suspended",
    defaultLabel: "Account Suspended",
    variant: "danger",
  },
  "ai-quota-breach": {
    key: "admin_audit_op_ai_quota_exceeded",
    defaultLabel: "AI Quota Exceeded",
    variant: "warning",
  },
  "admin-ai-credits-adjust": {
    key: "admin_audit_op_ai_credits_adjusted",
    defaultLabel: "AI Credits Adjusted",
    variant: "info",
  },
  "admin-ai-credits-request": {
    key: "admin_audit_op_ai_credits_request",
    defaultLabel: "AI Credit Request",
    variant: "info",
  },
  "admin-set-admin-status": {
    key: "admin_audit_op_admin_access",
    defaultLabel: "Admin Access",
    variant: "info",
  },
  "admin-revoked-sessions": {
    key: "admin_audit_op_sessions_revoked",
    defaultLabel: "Sessions Revoked",
    variant: "danger",
  },
  "admin-revoke-sessions": {
    key: "admin_audit_op_sessions_revoked",
    defaultLabel: "Sessions Revoked",
    variant: "danger",
  },
  "admin-added-email": {
    key: "admin_audit_op_email_added",
    defaultLabel: "Email Added",
    variant: "info",
  },
  "admin-removed-email": {
    key: "admin_audit_op_email_removed",
    defaultLabel: "Email Removed",
    variant: "warning",
  },
  "admin-set-primary-email": {
    key: "admin_audit_op_primary_email_changed",
    defaultLabel: "Primary Email Changed",
    variant: "info",
  },
  "admin-register": {
    key: "admin_audit_op_account_created",
    defaultLabel: "Account Created",
    variant: "positive",
  },
  register: {
    key: "admin_audit_op_account_created",
    defaultLabel: "Account Created",
    variant: "positive",
  },
  "transfer-project": {
    key: "admin_audit_op_project_transferred",
    defaultLabel: "Project Transferred",
    variant: "info",
  },
  "delete-account": {
    key: "admin_audit_op_account_deleted",
    defaultLabel: "Account Deleted",
    variant: "danger",
  },
  "restore-account": {
    key: "admin_audit_op_account_restored",
    defaultLabel: "Account Restored",
    variant: "positive",
  },
  "admin-restore-user": {
    key: "admin_audit_op_account_restored",
    defaultLabel: "Account Restored",
    variant: "positive",
  },
  "admin-update-user": {
    key: "admin_audit_op_profile_updated",
    defaultLabel: "Profile Updated",
    variant: "info",
  },
  "admin-generate-password-reset": {
    key: "admin_audit_op_password_reset_link",
    defaultLabel: "Password Reset Link",
    variant: "info",
  },
  "admin-suspend-user": {
    key: "admin_audit_op_account_suspended",
    defaultLabel: "Account Suspended",
    variant: "danger",
  },
  "admin-enable-user": {
    key: "admin_audit_op_account_enabled",
    defaultLabel: "Account Enabled",
    variant: "positive",
  },
  "admin-update-features": {
    key: "admin_audit_op_features_updated",
    defaultLabel: "Features Updated",
    variant: "info",
  },
  "admin-set-password": {
    key: "admin_audit_op_password_set",
    defaultLabel: "Password Set",
    variant: "warning",
  },
  "admin-view-activation-link": {
    key: "admin_audit_op_view_activation_link",
    defaultLabel: "Viewed activation link",
    variant: "info",
  },
  "admin-send-activation": {
    key: "admin_audit_op_activation_sent",
    defaultLabel: "Activation Email Sent",
    variant: "info",
  },
  "admin-send-password-reset": {
    key: "admin_audit_op_password_reset_sent",
    defaultLabel: "Password Reset Email Sent",
    variant: "info",
  },
  "admin-unlink-integration": {
    key: "admin_audit_op_integration_unlinked",
    defaultLabel: "Integration Unlinked",
    variant: "warning",
  },
  "admin-unlink-google-drive": {
    key: "admin_audit_op_google_drive_unlinked",
    defaultLabel: "Google Drive Unlinked",
    variant: "warning",
  },
  "admin-transfer-projects": {
    key: "admin_audit_op_projects_transferred",
    defaultLabel: "Projects Transferred",
    variant: "info",
  },
  "admin-change-tex-live": {
    key: "admin_audit_op_tex_live_changed",
    defaultLabel: "TeX Live Version Changed",
    variant: "info",
  },
  "open-in-overleaf-import": {
    key: "admin_audit_op_open_in_app_import",
    defaultLabel: "Project Imported from Website",
    variant: "info",
  },
  // A project's own log (projectAuditLogEntries)
  "project-created": { key: "admin_audit_op_project_created", defaultLabel: "Project Created", variant: "positive" },
  "project-cloned": { key: "admin_audit_op_project_cloned", defaultLabel: "Project Cloned", variant: "info" },
  "project-deleted": { key: "admin_audit_op_project_deleted", defaultLabel: "Project Deleted", variant: "danger" },
  "project-restored": { key: "admin_audit_op_project_restored", defaultLabel: "Project Restored", variant: "positive" },
  "project-archived": { key: "admin_audit_op_project_archived", defaultLabel: "Project Archived", variant: "neutral" },
  "project-unarchived": { key: "admin_audit_op_project_unarchived", defaultLabel: "Project Unarchived", variant: "neutral" },
  "project-trashed": { key: "admin_audit_op_project_trashed", defaultLabel: "Project Trashed", variant: "warning" },
  "project-untrashed": { key: "admin_audit_op_project_untrashed", defaultLabel: "Project Restored from Trash", variant: "positive" },
  "project-downloaded": { key: "admin_audit_op_project_downloaded", defaultLabel: "Project Downloaded", variant: "info" },
  "project-history-version-restored": { key: "admin_audit_op_history_version_restored", defaultLabel: "History Version Restored", variant: "warning" },
  "project-history-version-downloaded": { key: "admin_audit_op_history_version_downloaded", defaultLabel: "History Version Downloaded", variant: "info" },
  "transfer-ownership": { key: "admin_audit_op_project_transferred", defaultLabel: "Project Transferred", variant: "info" },
  "send-invite": { key: "admin_audit_op_invite_sent", defaultLabel: "Invite Sent", variant: "info" },
  "resend-invite": { key: "admin_audit_op_invite_resent", defaultLabel: "Invite Resent", variant: "info" },
  "revoke-invite": { key: "admin_audit_op_invite_revoked", defaultLabel: "Invite Revoked", variant: "warning" },
  "accept-invite": { key: "admin_audit_op_invite_accepted", defaultLabel: "Invite Accepted", variant: "positive" },
  "remove-collaborator": { key: "admin_audit_op_collaborator_removed", defaultLabel: "Collaborator Removed", variant: "warning" },
  "leave-project": { key: "admin_audit_op_left_project", defaultLabel: "Left Project", variant: "neutral" },
  "project-role-changed": { key: "admin_audit_op_role_changed", defaultLabel: "Collaborator Role Changed", variant: "info" },
  "editor-moved-to-pending": { key: "admin_audit_op_editor_moved_to_pending", defaultLabel: "Editor Moved to Pending", variant: "warning" },
  "accept-via-link-sharing": { key: "admin_audit_op_joined_via_link", defaultLabel: "Joined via Link Sharing", variant: "positive" },
  "join-via-token": { key: "admin_audit_op_joined_via_link", defaultLabel: "Joined via Link Sharing", variant: "positive" },
  "readonly-via-sharing-updates": { key: "admin_audit_op_readonly_via_sharing_updates", defaultLabel: "Made Read-Only by Sharing Changes", variant: "warning" },
  "toggle-access-level": { key: "admin_audit_op_link_sharing_changed", defaultLabel: "Link Sharing Changed", variant: "info" },
  "sharing-link-created": { key: "admin_audit_op_sharing_link_created", defaultLabel: "Sharing Link Created", variant: "info" },
  "sharing-link-updated": { key: "admin_audit_op_sharing_link_updated", defaultLabel: "Sharing Link Updated", variant: "info" },
  // Site admin actions on projects and accounts
  "admin-transfer-project": { key: "admin_audit_op_project_transferred", defaultLabel: "Project Transferred", variant: "info" },
  "admin-delete-project": { key: "admin_audit_op_project_deleted", defaultLabel: "Project Deleted", variant: "danger" },
  "admin-restore-project": { key: "admin_audit_op_project_restored", defaultLabel: "Project Restored", variant: "positive" },
  "admin-purge-project": { key: "admin_audit_op_project_purged", defaultLabel: "Project Permanently Deleted", variant: "danger" },
  "admin-delete-user": { key: "admin_audit_op_account_deleted", defaultLabel: "Account Deleted", variant: "danger" },
  "admin-purge-deleted-user": { key: "admin_audit_op_account_purged", defaultLabel: "Account Permanently Deleted", variant: "danger" },
  // Git sync accounts
  "link-gitlab": { key: "admin_audit_op_gitlab_linked", defaultLabel: "GitLab Linked", variant: "positive" },
  "unlink-gitlab": { key: "admin_audit_op_gitlab_unlinked", defaultLabel: "GitLab Unlinked", variant: "warning" },
  "link-gitea": { key: "admin_audit_op_gitea_linked", defaultLabel: "Gitea Linked", variant: "positive" },
  "unlink-gitea": { key: "admin_audit_op_gitea_unlinked", defaultLabel: "Gitea Unlinked", variant: "warning" },
};

// project-exported-<format>, written by the editor's export menu
const EXPORT_PREFIX = "project-exported-";
const EXPORT_FORMATS: Record<string, string> = { markdown: "Markdown", docx: "DOCX" };

function humanize(key: string) {
  const text = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Detail field labels; a field not listed falls back to its humanized name
const INFO_LABELS: Record<string, (t: TFunction) => string> = {
  email: (t) => t("email", "Email"),
  name: (t) => t("name", "Name"),
  role: (t) => t("role", "Role"),
  status: (t) => t("status", "Status"),
  accessLevel: (t) => t("admin_audit_info_access_level", "Access level"),
  collaboratorEmail: (t) => t("admin_audit_info_collaborator_email", "Collaborator email"),
  destinationUserId: (t) => t("admin_audit_info_destination_user_id", "Destination user ID"),
  expiresAt: (t) => t("admin_audit_info_expires_at", "Expires at"),
  failedProjectIds: (t) => t("admin_audit_info_failed_project_ids", "Failed project IDs"),
  provider: (t) => t("provider", "Provider"),
  githubSync: (t) => t("github", "GitHub"),
  gitlabSync: (t) => t("gitlab", "GitLab"),
  giteaSync: (t) => t("gitea", "Gitea"),
  dropboxSync: (t) => t("dropbox", "Dropbox"),
  nextcloudSync: (t) => t("nextcloud", "Nextcloud"),
  githubUsername: (t) => t("admin_audit_info_github_username", "GitHub username"),
  importBytes: (t) => t("admin_audit_info_import_bytes", "Imported bytes"),
  importCompiler: (t) => t("admin_audit_info_import_compiler", "Compiler"),
  importFiles: (t) => t("admin_audit_info_import_files", "Files supplied"),
  importHosts: (t) => t("admin_audit_info_import_hosts", "Source hosts"),
  inviteId: (t) => t("admin_audit_info_invite_id", "Invite ID"),
  isAdmin: (t) => t("admin_audit_info_is_admin", "Site admin"),
  method: (t) => t("admin_audit_info_method", "Method"),
  newEmail: (t) => t("admin_audit_info_new_email", "New email"),
  newOwnerId: (t) => t("admin_audit_info_new_owner_id", "New owner ID"),
  newPrimaryEmail: (t) => t("admin_audit_info_new_primary_email", "New primary email"),
  newSecondaryEmail: (t) => t("admin_audit_info_new_secondary_email", "New secondary email"),
  oldEmail: (t) => t("admin_audit_info_old_email", "Old email"),
  oldPrimaryEmail: (t) => t("admin_audit_info_old_primary_email", "Old primary email"),
  passwordSet: (t) => t("admin_audit_info_password_set", "Password set"),
  pendingEditor: (t) => t("admin_audit_info_pending_editor", "Pending editor"),
  previousOwnerId: (t) => t("admin_audit_info_previous_owner_id", "Previous owner ID"),
  previousStatus: (t) => t("admin_audit_info_previous_status", "Previous status"),
  privileges: (t) => t("admin_audit_info_privileges", "Privileges"),
  projectCount: (t) => t("admin_audit_info_project_count", "Project count"),
  projectId: (t) => t("admin_audit_info_project_id", "Project ID"),
  providerId: (t) => t("admin_audit_info_provider_id", "Provider ID"),
  publicAccessLevel: (t) => t("admin_audit_info_public_access_level", "Public access level"),
  readOnly: (t) => t("admin_audit_info_read_only", "Read only"),
  reconfirm: (t) => t("admin_audit_info_reconfirm", "Reconfirm"),
  removedEmail: (t) => t("admin_audit_info_removed_email", "Removed email"),
  restoredProjectCount: (t) => t("admin_audit_info_restored_project_count", "Restored projects"),
  sendEmail: (t) => t("admin_audit_info_send_email", "Email sent"),
  sessions: (t) => t("admin_audit_info_sessions", "Sessions"),
  source: (t) => t("admin_audit_info_source", "Source"),
  sourceProjectId: (t) => t("admin_audit_info_source_project_id", "Source project ID"),
  ssoOnly: (t) => t("admin_audit_info_sso_only", "SSO only"),
  subscriptionId: (t) => t("admin_audit_info_subscription_id", "Subscription ID"),
  suspended: (t) => t("admin_audit_info_suspended", "Suspended"),
  tokenPrefix: (t) => t("admin_audit_info_token_prefix", "Token prefix"),
  toUserId: (t) => t("admin_audit_info_to_user_id", "Recipient user ID"),
  transferredCount: (t) => t("admin_audit_info_transferred_count", "Transferred projects"),
  userId: (t) => t("admin_audit_info_user_id", "User ID"),
  imageName: (t) => t("tex_live_version", "TeX Live version"),
  emailSent: (t) => t("admin_audit_info_send_email", "Email sent"),
  first_name: (t) => t("first_name", "First name"),
  last_name: (t) => t("last_name", "Last name"),
  error: (t) => t("error", "Error"),
  bytes: (t) => t("size", "Size"),
  revokedCount: (t) => t("admin_audit_info_revoked_count", "Revoked sessions"),
  userToRemoveId: (t) => t("admin_audit_info_user_to_remove_id", "Removed user ID"),
  action: (t) => t("admin_audit_info_action", "Action"),
  amount: (t) => t("admin_audit_info_amount", "Amount"),
  fromKnownDevice: (t) => t("admin_audit_info_from_known_device", "Known device"),
  institutionEmail: (t) => t("admin_audit_info_institution_email", "Institution email"),
  providerName: (t) => t("admin_audit_info_provider_name", "Provider name"),
  invitedMember: (t) => t("admin_audit_info_invited_member", "Invited member"),
  tokenMember: (t) => t("admin_audit_info_token_member", "Link-sharing member"),
  isSelf: (t) => t("admin_audit_info_is_self", "Own account"),
  retainedSelf: (t) => t("admin_audit_info_retained_self", "Current session kept"),
  // admin-update-features: the feature names of the Features tab
  trackChanges: (t) => t("track_changes", "Track changes"),
  versioning: (t) => t("full_project_history", "Full project history"),
  symbolPalette: (t) => t("symbol_palette", "Symbol palette"),
  offlineMode: (t) => t("offline_editing", "Offline editing"),
  gitBridge: (t) => t("git_integration", "Git integration"),
  googleDrive: (t) => t("google_drive", "Google Drive"),
  pandocConversions: (t) => t("document_conversion", "Document conversion"),
  bulkImport: (t) => t("bulk_project_import", "Bulk project import"),
  pythonRunner: (t) => t("python_runner", "Python runner"),
  crossReferences: (t) => t("cross_references", "Cross-references"),
  currentPageCompile: (t) => t("current_page_compile", "Current page compile"),
  phitex: () => "PhiTeX",
  typst: () => "Typst",
  library: (t) => t("my_library", "My Library"),
  visualBibEditor: (t) => t("visual_bib_editor", "Visual .bib editor"),
  citeAutocomplete: (t) => t("cite_autocomplete_with_library", "Citation suggestions from your library"),
  referencePicker: (t) => t("reference_search", "Advanced reference search"),
  accountLinking: (t) => t("reference_manager_linking", "Zotero and Mendeley linking"),
  linkedBibFiles: (t) => t("linked_bib_files", "Zotero and Mendeley .bib files in projects"),
  librarySync: (t) => t("reference_sync", "Reference manager sync"),
  liveReferenceSearch: (t) => t("live_reference_search", "Live search in reference managers"),
  ai: (t) => t("ai_features", "AI features"),
  autoVersionLabels: (t) => t("automatic_version_labels", "Automatic version labels"),
  mcp: (t) => t("homepage_app_mcp_title", "MCP server"),
  readingTools: (t) => t("ai_reading_tools", "AI reading tools"),
  editingTools: (t) => t("ai_editing_tools", "AI file editing tools"),
  compileTools: (t) => t("ai_compile_tools", "AI compile tools"),
  pdfTools: (t) => t("ai_pdf_tools", "AI PDF tools"),
  settingsTools: (t) => t("ai_settings_tools", "AI settings tools"),
  collaboratorTools: (t) => t("ai_collaborator_tools", "AI collaborator tools"),
  webTools: (t) => t("ai_web_tools", "AI web tools"),
  connectorTools: (t) => t("ai_connector_tools", "AI connector tools"),
  projectTools: (t) => t("mcp_project_tools", "MCP project tools"),
  tagTools: (t) => t("mcp_tag_tools", "MCP tag tools"),
  collaborators: (t) => t("collaborators_per_project", "Collaborators per project"),
  compileTimeout: (t) => t("compile_timeout", "Compile timeout"),
  templatePublishing: (t) => t("admin_feature_template_publishing", "Template publishing"),
  templateStorage: (t) => t("admin_feature_template_storage", "Template storage (MB)"),
};

// Coded values written by other features
// Project roles, as the share dialog names them
const ROLE_VALUES: Record<string, (t: TFunction) => string> = {
  owner: (t) => t("owner", "Owner"),
  readAndWrite: (t) => t("role_editor", "Editor"),
  readOnly: (t) => t("viewer", "Viewer"),
  review: (t) => t("reviewer", "Reviewer"),
};

const INFO_VALUE_LABELS: Record<string, Record<string, (t: TFunction) => string>> = {
  // admin-ai-credits-adjust and admin-ai-credits-request, as the AI tab names them
  action: {
    grant: (t) => t("ai_assist_admin_grant_credits", "Grant credits"),
    deduct: (t) => t("ai_assist_admin_deduct_credits", "Deduct credits"),
    reset: (t) => t("admin_ai_reset_credits", "Reset credits"),
    allowance: (t) => t("ai_assist_monthly_allowance", "Monthly allowance"),
    approve: (t) => t("ai_assist_admin_request_status_approved", "Approved"),
    decline: (t) => t("ai_assist_admin_request_status_declined", "Declined"),
  },
  publicAccessLevel: {
    private: (t) => t("private", "Private"),
    tokenBased: (t) => t("link_sharing", "Link sharing"),
  },
  privileges: ROLE_VALUES,
  privilegeLevel: ROLE_VALUES,
  role: ROLE_VALUES,
  method: {
    Registration: (t) => t("admin_audit_value_registration", "Registration"),
    "Password reset, set new password": (t) => t("password_reset", "Password reset"),
  },
  // admin-unlink-integration
  provider: {
    dropbox: (t) => t("dropbox", "Dropbox"),
    gitea: (t) => t("gitea", "Gitea"),
    gitlab: (t) => t("gitlab", "GitLab"),
    mendeley: (t) => t("mendeley", "Mendeley"),
    nextcloud: (t) => t("nextcloud", "Nextcloud"),
    zotero: (t) => t("zotero", "Zotero"),
  },
  source: {
    snip: (t) => t("admin_audit_value_import_snip", "Code snippet"),
    snip_uri: (t) => t("admin_audit_value_import_snip_uri", "Files from a link"),
    zip_uri: (t) => t("admin_audit_value_import_zip_uri", "ZIP archive from a link"),
  },
};

function infoLabel(key: string, t: TFunction): string {
  return INFO_LABELS[key]?.(t) ?? humanize(key);
}

function infoValue(key: string, value: unknown, t: TFunction, operation?: string): string {
  // admin-update-features stores the admin's changes; null is a reset
  if (operation === "admin-update-features") {
    if (value === null) return t("admin_stats_default", "Default");
    if (typeof value === "boolean") return value ? t("on", "On") : t("off", "Off");
    if (key === "collaborators" && value === -1) return t("unlimited", "Unlimited");
  }
  const coded = typeof value === "string" ? INFO_VALUE_LABELS[key]?.[value] : undefined;
  return coded ? coded(t) : formatInfoValue(value, t);
}

// Fields that carry no meaning for an admin reading the trail
const HIDDEN_INFO_KEYS = new Set(["captcha", "token", "script"]);

function getVisibleInfo(info: AuditLogEntry["info"]): [string, unknown][] {
  if (!info || typeof info !== "object") return [];
  return Object.entries(info).filter(
    ([key, value]) =>
      !HIDDEN_INFO_KEYS.has(key) &&
      !(key === "method" && value === "Password login"),
  );
}

function formatInfoValue(value: unknown, t: TFunction): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") {
    return value ? t("admin_access_yes", "Yes") : t("admin_access_no", "No");
  }
  if (Array.isArray(value)) {
    return value.some((item) => item && typeof item === "object")
      ? String(value.length)
      : value.map((item) => formatInfoValue(item, t)).join(", ");
  }
  if (typeof value === "object") {
    return Object.entries(value)
      .map(([k, v]) => `${infoLabel(k, t)}: ${infoValue(k, v, t)}`)
      .join(", ");
  }
  return String(value);
}

// unknown operations are shown humanized, e.g. "admin-future-op" as "Admin future op"
function operationLabel(operation: string, t: TFunction): string {
  const badge = OPERATION_BADGES[operation];
  if (badge) return t(badge.key, badge.defaultLabel);
  if (operation.startsWith(EXPORT_PREFIX)) {
    const format = operation.slice(EXPORT_PREFIX.length);
    return t("admin_audit_op_project_exported", "Project Exported (__format__)", {
      format: EXPORT_FORMATS[format] ?? format.toUpperCase(),
    });
  }
  return humanize(operation);
}

function renderBadge(operation: string, t: TFunction) {
  const badge = OPERATION_BADGES[operation];
  // The raw operation code stays out of the UI; the label is translated
  return (
    <AdminBadge variant={badge?.variant ?? "neutral"}>
      {operationLabel(operation, t)}
    </AdminBadge>
  );
}

export default function AdminUserAuditTrailCard({
  userId,
  endpoint,
  title,
  emptyText,
}: AdminUserAuditTrailCardProps) {
  const url = endpoint ?? `/admin/users/api/users/${userId}/audit-logs`;
  const { t } = useTranslation();
  const compact = useCompactTable();
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [pageSize, setPageSize] = useState(10);
  const [error, setError] = useState<string | null>(null);
  const [operation, setOperation] = useState("");
  const [search, setSearch] = useState("");
  // the search applies after a short pause in typing, from the first page
  const [appliedSearch, setAppliedSearch] = useState("");
  const [operations, setOperations] = useState<
    { operation: string; count: number }[]
  >([]);
  const [allCount, setAllCount] = useState<number | null>(null);
  // every action this log has shown, for matching the search to labels
  const knownOperations = useRef(new Set(Object.keys(OPERATION_BADGES)));

  useEffect(() => {
    let isCancelled = false;

    async function fetchLogs() {
      setIsLoading(true);
      setError(null);

      try {
        const operationParam = operation
          ? `&operation=${encodeURIComponent(operation)}`
          : "";
        // The table shows translated labels, so the search also matches them:
        // the actions whose label contains the text go along as codes
        const labelMatches = appliedSearch
          ? [...knownOperations.current].filter((code) =>
              operationLabel(code, t)
                .toLocaleLowerCase()
                .includes(appliedSearch.toLocaleLowerCase()),
            )
          : [];
        const searchParam = appliedSearch
          ? `&search=${encodeURIComponent(appliedSearch)}${
              labelMatches.length
                ? `&searchOperations=${encodeURIComponent(labelMatches.join(","))}`
                : ""
            }`
          : "";
        const res = await getJSON<{
          auditLogs: AuditLogEntry[];
          total: number;
          page: number;
          totalPages: number;
          counts?: {
            all: number;
            operations: { operation: string; count: number }[];
          };
        }>(
          `${url}?page=${page}&limit=${pageSize}${operationParam}${searchParam}`,
        );

        if (!isCancelled) {
          setLogs(res.auditLogs || []);
          setTotal(res.total ?? 0);
          setTotalPages(res.totalPages ?? 1);
          if (res.counts) {
            setAllCount(res.counts.all);
            setOperations(res.counts.operations || []);
            for (const item of res.counts.operations || []) {
              knownOperations.current.add(item.operation);
            }
          }
        }
      } catch (err: any) {
        if (!isCancelled) {
          setError(
            err?.message ||
              t("admin_load_audit_logs_failed", "Failed to load audit logs"),
          );
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    fetchLogs();

    return () => {
      isCancelled = true;
    };
  }, [url, page, pageSize, operation, appliedSearch, t]);

  useEffect(() => {
    if (search.trim() === appliedSearch) return;
    const handler = window.setTimeout(() => {
      setAppliedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(handler);
  }, [search, appliedSearch]);

  const operationOptions = [
    {
      value: "",
      label: t("admin_audit_filter_all", "All (__count__)", {
        count: allCount ?? 0,
      }),
    },
    ...operations.map((item) => ({
      value: item.operation,
      label: operationLabel(item.operation, t),
      count: item.count,
    })),
  ];

  return (
    <AdminSection
      id="admin-user-audit-title"
      title={
        <span className="d-inline-flex align-items-center gap-2">
          {title ?? t("admin_security_audit_trail", "Security Audit Trail")}
          <AdminBadge variant={total > 0 ? "info" : "neutral"}>
            {total === 1
              ? t("admin_events_count_one", "1 Event")
              : t("admin_events_count_other", "__count__ Events", {
                  count: total,
                })}
          </AdminBadge>
        </span>
      }
    >
      {error ? (
        <Notification type="error" content={error} className="mb-3" />
      ) : null}

      <ListToolbar
        search={
          <ListSearch
            value={search}
            onChange={setSearch}
            placeholder={t(
              "admin_audit_search_placeholder",
              "Search by action or IP address...",
            )}
          />
        }
      />

      <AdminTable loading={isLoading && logs.length > 0}>
        <thead>
          <tr>
            <FilterHeader
              id="admin-audit-operation-filter"
              title={t("admin_audit_filter_label", "Action")}
              value={operation}
              defaultValue=""
              options={operationOptions}
              onChange={(value) => {
                setOperation(value);
                setPage(1);
              }}
            />
            {!compact && (
              <>
                <th scope="col">{t("initiator", "Initiator")}</th>
                <th scope="col">{t("admin_ip_address", "IP address")}</th>
                <th scope="col">{t("details", "Details")}</th>
                <th scope="col">{t("date", "Date")}</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {isLoading && logs.length === 0 ? (
            <EmptyRow colSpan={5}>
              <OLSpinner />
            </EmptyRow>
          ) : logs.length === 0 ? (
            <EmptyRow colSpan={5}>
              {emptyText ??
                t(
                  "admin_no_audit_events",
                  "No audit trail events recorded for this user.",
                )}
            </EmptyRow>
          ) : (
            logs.map((log) => {
              const infoEntries = getVisibleInfo(log.info);
              const showInitiator = Boolean(log.initiatorId);
              const logDate = getEntryDate(log);

              const initiator = showInitiator ? (
                <>
                  <div className="admin-panel-primary">
                    {log.initiator && log.initiatorId ? (
                      <a href={`/admin/users/${log.initiatorId}`}>
                        {log.initiator.name || log.initiator.email || t("admin_deleted_user", "Deleted user")}
                      </a>
                    ) : (log.initiatorId || "—")}
                    {log.initiator?.deleted ? (
                      <AdminBadge variant="danger">
                        {t("admin_deleted_user", "Deleted user")}
                      </AdminBadge>
                    ) : null}
                  </div>
                  {log.initiator?.name && log.initiator?.email ? (
                    <div className="admin-panel-secondary admin-panel-cell-break">
                      {log.initiator.email}
                    </div>
                  ) : null}
                </>
              ) : (
                <span className="admin-panel-muted">—</span>
              );
              const details = infoEntries.length > 0 ? (
                <div className="d-flex flex-column gap-1 small">
                  {infoEntries.map(([key, value]) => (
                    <span key={key}>
                      <span className="admin-panel-muted">{infoLabel(key, t)}:</span>{" "}
                      <span className="admin-panel-cell-break">
                        {infoValue(key, value, t, log.operation)}
                      </span>
                    </span>
                  ))}
                </div>
              ) : (
                <span className="admin-panel-muted">—</span>
              );
              const date = (
                <span title={logDate ? logDate.toLocaleString(uiLocale()) : undefined}>
                  {logDate ? relativeTime(logDate) : "—"}
                </span>
              );

              return (
                <tr key={log._id}>
                  <td className="admin-panel-cell-break">
                    {renderBadge(log.operation, t)}
                    {compact && (
                      <div className="d-flex flex-column gap-1 mt-1">
                        {initiator}
                        <div className="admin-panel-secondary">{date} · {log.ipAddress || "—"}</div>
                        {infoEntries.length > 0 && details}
                      </div>
                    )}
                  </td>
                  {!compact && (
                    <>
                      <td className="admin-panel-cell-user">{initiator}</td>
                      <td className="font-monospace admin-panel-cell-break">{log.ipAddress || "—"}</td>
                      <td>{details}</td>
                      <td className="admin-panel-cell-nowrap">{date}</td>
                    </>
                  )}
                </tr>
              );
            })
          )}
        </tbody>
      </AdminTable>

      <ListFooter
        id="admin-audit"
        total={total}
        page={page}
        totalPages={totalPages}
        onPageChange={setPage}
        pageSize={pageSize}
        onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
        disabled={isLoading}
      />
    </AdminSection>
  );
}
