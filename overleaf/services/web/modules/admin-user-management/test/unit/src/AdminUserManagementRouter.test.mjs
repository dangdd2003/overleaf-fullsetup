vi.mock('../../../app/src/AdminUserAccountRoutes.mjs', () => ({ default: { apply: vi.fn() } }))
vi.mock('../../../app/src/AdminUserCredentialsRoutes.mjs', () => ({ default: { apply: vi.fn() } }))
vi.mock('../../../app/src/AdminUserIntegrationsRoutes.mjs', () => ({ default: { apply: vi.fn() } }))
vi.mock('../../../app/src/AdminUserProjectsController.mjs', () => ({ default: { transferProject: vi.fn(), batchTransferProjects: vi.fn(), deleteProject: vi.fn(), restoreProject: vi.fn(), purgeProject: vi.fn(), batchDeleteProjects: vi.fn(), batchRestoreProjects: vi.fn(), batchPurgeProjects: vi.fn() } }))
// The real helper is covered by AdminUserGuards.test.mjs; this keeps the router's import chain light
vi.mock('../../../app/src/AdminUserGuards.mjs', () => ({
  isObjectIdString: value => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value),
  isSameUser: (a, b) => String(a).toLowerCase() === String(b).toLowerCase(),
}))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({ default: { getLoggedInUserId: session => session.userId } }))
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({ default: { promises: { findAllUsersProjects: async () => ({}) } } }))
vi.mock('../../../../../app/src/Features/Editor/EditorRealTimeController.mjs', () => ({ default: { emitToRoom: () => {} } }))
vi.mock('../../../../../app/src/Features/Tags/TagsHandler.mjs', () => ({ default: { promises: { createTag: async () => ({ _id: 'tag-1' }), addProjectToTag: async () => {} } } }))
import { describe, it, expect, vi, beforeEach } from "vitest";
import AdminUserManagementRouter from "../../../app/src/AdminUserManagementRouter.mjs";
import Features from "../../../../../app/src/infrastructure/Features.mjs";
import AuthenticationController from "../../../../../app/src/Features/Authentication/AuthenticationController.mjs";
import AuthorizationMiddleware from "../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs";
import UserEmailsController from "../../../../../app/src/Features/User/UserEmailsController.mjs";
import AdminUserAccountRoutes from "../../../app/src/AdminUserAccountRoutes.mjs";
import AdminUserCredentialsRoutes from "../../../app/src/AdminUserCredentialsRoutes.mjs";
import AdminUserIntegrationsRoutes from "../../../app/src/AdminUserIntegrationsRoutes.mjs";

vi.mock("@overleaf/logger", () => ({
  default: {
    debug: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock(
  "../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs",
  () => ({
    default: {
      ensureUserIsSiteAdmin: vi.fn((req, res, next) => next()),
    },
  }),
);

vi.mock(
  "../../../../../app/src/Features/Authentication/AuthenticationController.mjs",
  () => ({
    default: {
      requireLogin: vi.fn(() => (req, res, next) => next()),
    },
  }),
);

vi.mock("../../../app/src/AdminUserAiController.mjs", () => ({
  default: { getAiCredits: vi.fn(), getAiHistory: vi.fn(), adjustAiCredits: vi.fn() },
}));

vi.mock("../../../../../app/src/Features/User/UserEmailsController.mjs", () => ({
  default: {
    addWithConfirmationCode: vi.fn(),
    checkNewSecondaryEmailConfirmationCode: vi.fn(),
    resendNewSecondaryEmailConfirmationCode: vi.fn(),
    setDefault: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock("../../../../../app/src/Features/Captcha/CaptchaMiddleware.mjs", () => ({
  default: { validateCaptcha: vi.fn(() => (req, res, next) => next()) },
}));

vi.mock(
  "../../../../../app/src/Features/Security/RateLimiterMiddleware.mjs",
  () => ({
    default: {
      rateLimit: vi.fn(() => (req, res, next) => next()),
    },
  }),
);

vi.mock("../../../../../app/src/infrastructure/RateLimiter.mjs", () => {
  return {
    RateLimiter: function () {},
  };
});

vi.mock("../../../../../app/src/infrastructure/Features.mjs", () => ({
  default: {
    hasFeature: vi.fn(),
    externalAuthenticationSystemUsed: vi.fn(),
  },
}));

vi.mock("../../../app/src/AdminUserManagementController.mjs", () => ({
  default: {
    renderUserListPage: vi.fn(),
    renderOverviewPage: vi.fn(),
    renderUserDetailPage: vi.fn(),
    getActiveUsers: vi.fn(),
    getDeletedUsers: vi.fn(),
    getUser: vi.fn(),
    updateUserProfile: vi.fn(),
    updateAdminStatus: vi.fn(),
    generatePasswordResetLink: vi.fn(),
    deleteUser: vi.fn(),
    restoreUser: vi.fn(),
    purgeDeletedUser: vi.fn(),
    getUserSessions: vi.fn(),
    revokeUserSessions: vi.fn(),
    addEmail: vi.fn(),
    removeEmail: vi.fn(),
    setPrimaryEmail: vi.fn(),
    getUserProjects: vi.fn(),
    searchUsers: vi.fn(),
    transferProject: vi.fn(),
    transferAllProjects: vi.fn(),
    getUserAuditLogs: vi.fn(),
    bulkCreateUsers: vi.fn(),
    batchDeleteUsers: vi.fn(),
    batchRevokeUserSessions: vi.fn(),
    batchRestoreUsers: vi.fn(),
    batchPurgeDeletedUsers: vi.fn(),
  },
}));

describe("AdminUserManagementRouter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("registers no routes when feature is disabled, so the instance matches upstream", () => {
    Features.hasFeature.mockReturnValue(false);
    const mockWebRouter = {
      get: vi.fn(),
      post: vi.fn(),
      use: vi.fn(),
      param: vi.fn(),
    };

    AdminUserManagementRouter.apply(mockWebRouter);

    expect(mockWebRouter.get).not.toHaveBeenCalled();
    expect(mockWebRouter.post).not.toHaveBeenCalled();
  });

  it("hands every route group the shared limiter, and none when disabled", () => {
    const groups = [
      AdminUserAccountRoutes,
      AdminUserCredentialsRoutes,
      AdminUserIntegrationsRoutes,
    ];
    Features.hasFeature.mockReturnValue(false);
    AdminUserManagementRouter.apply({ get: vi.fn(), post: vi.fn(), use: vi.fn(), param: vi.fn() });
    for (const group of groups) expect(group.apply).not.toHaveBeenCalled();

    Features.hasFeature.mockReturnValue(true);
    const mockWebRouter = { get: vi.fn(), post: vi.fn(), use: vi.fn(), param: vi.fn() };
    AdminUserManagementRouter.apply(mockWebRouter);
    for (const group of groups) {
      expect(group.apply).toHaveBeenCalledWith(mockWebRouter, {
        rateLimit: expect.any(Function),
      });
    }
  });

  it("registers all admin user management routes when feature is enabled", () => {
    Features.hasFeature.mockReturnValue(true);
    const mockWebRouter = {
      get: vi.fn(),
      post: vi.fn(),
      use: vi.fn(),
      param: vi.fn(),
    };

    AdminUserManagementRouter.apply(mockWebRouter);

    const getPaths = mockWebRouter.get.mock.calls.map((call) => call[0]);
    const postPaths = mockWebRouter.post.mock.calls.map((call) => call[0]);

    expect(getPaths).toContain("/admin/user");
    expect(getPaths).toContain("/admin/users");
    expect(getPaths).toContain("/admin/users/overview");
    expect(getPaths).toContain("/admin/users/api/users");
    expect(getPaths).toContain("/admin/users/api/deleted-users");
    expect(getPaths).toContain("/admin/users/api/search-users");
    expect(getPaths).toContain("/admin/users/api/users/:userId");
    expect(getPaths).toContain("/admin/users/api/users/:userId/sessions");
    expect(getPaths).toContain("/admin/users/api/users/:userId/projects");
    expect(getPaths).toContain("/admin/users/api/users/:userId/audit-logs");
    expect(getPaths).toContain("/admin/users/:userId");

    expect(postPaths).toContain("/admin/users/api/users/bulk-create");
    expect(postPaths).toContain(
      "/admin/users/api/users/:userId/sessions/revoke",
    );
    expect(postPaths).toContain("/admin/users/api/users/:userId/profile");
    expect(postPaths).toContain("/admin/users/api/users/:userId/admin");
    expect(postPaths).toContain(
      "/admin/users/api/users/:userId/password-reset-link",
    );
    expect(postPaths).toContain("/admin/users/api/users/:userId/delete");
    expect(postPaths).toContain("/admin/users/api/users/batch-delete");
    expect(postPaths).toContain("/admin/users/api/users/batch-revoke-sessions");
    expect(postPaths).toContain("/admin/users/api/users/:userId/restore");
    expect(postPaths).toContain("/admin/users/api/users/batch-restore");
    expect(postPaths).toContain("/admin/users/api/deleted-users/:userId/purge");
    expect(postPaths).toContain("/admin/users/api/deleted-users/batch-purge");
    expect(postPaths).toContain("/admin/users/api/users/:userId/emails/add");
    expect(postPaths).toContain("/admin/users/api/users/:userId/emails/remove");
    expect(postPaths).toContain(
      "/admin/users/api/users/:userId/emails/set-primary",
    );
    expect(postPaths).toContain(
      "/admin/users/api/users/:userId/projects/:projectId/transfer",
    );
    expect(postPaths).toContain(
      "/admin/users/api/users/:userId/projects/transfer-all",
    );
  });

  describe("self-service email routes", () => {
    const emailPaths = [
      "/user/emails/secondary",
      "/user/emails/confirm-secondary",
      "/user/emails/resend-secondary-confirmation",
      "/user/emails/default",
      "/user/emails/delete",
    ];

    function emailRoutes(...features) {
      Features.hasFeature.mockImplementation((feature) =>
        ["admin-user-management", ...features].includes(feature),
      );
      const webRouter = { get: vi.fn(), post: vi.fn(), use: vi.fn(), param: vi.fn() };
      AdminUserManagementRouter.apply(webRouter);
      return new Map(
        webRouter.post.mock.calls
          .filter(([path]) => path.startsWith("/user/emails/"))
          .map(([path, ...handlers]) => [path, handlers]),
      );
    }

    it("are core's handlers, behind login", () => {
      const requireLogin = vi.fn();
      AuthenticationController.requireLogin.mockReturnValue(requireLogin);
      const routes = emailRoutes("multiple-emails");
      expect([...routes.keys()]).toEqual(emailPaths);
      for (const handlers of routes.values()) expect(handlers[0]).toBe(requireLogin);
      expect([...routes.values()].map((handlers) => handlers.at(-1))).toEqual([
        UserEmailsController.addWithConfirmationCode,
        UserEmailsController.checkNewSecondaryEmailConfirmationCode,
        UserEmailsController.resendNewSecondaryEmailConfirmationCode,
        UserEmailsController.setDefault,
        UserEmailsController.remove,
      ]);
    });

    it("are not registered when emails cannot be confirmed", () => {
      expect(emailRoutes().size).toBe(0);
    });

    it("leave default and delete to the core router with affiliations", () => {
      const routes = emailRoutes("multiple-emails", "affiliations");
      expect([...routes.keys()]).toEqual(emailPaths.slice(0, 3));
    });

    it("refuse to change the primary email with LDAP or SAML login", () => {
      const guard = emailRoutes("multiple-emails").get("/user/emails/default").at(-2);
      const req = { i18n: { translate: (key) => key } };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      Features.externalAuthenticationSystemUsed.mockReturnValue(true);
      guard(req, res, next);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();

      Features.externalAuthenticationSystemUsed.mockReturnValue(false);
      guard(req, res, next);
      expect(next).toHaveBeenCalledOnce();
    });
  });

  describe("admin API guards", () => {
    const apiPaths = ["/admin/users/api"];

    it("sets no-store, then requires login and the admin check, before any route is registered", () => {
      Features.hasFeature.mockReturnValue(true);
      const mockWebRouter = { get: vi.fn(), post: vi.fn(), use: vi.fn(), param: vi.fn() };

      AdminUserManagementRouter.apply(mockWebRouter);

      const [noStoreCall, authCall] = mockWebRouter.use.mock.calls;
      expect(noStoreCall[0]).toEqual(apiPaths);
      expect(authCall[0]).toEqual(apiPaths);
      expect(authCall[1]).toEqual(expect.any(Function));
      expect(authCall[2]).toBe(AuthorizationMiddleware.ensureUserIsSiteAdmin);
      expect(mockWebRouter.use.mock.invocationCallOrder[1]).toBeLessThan(
        mockWebRouter.get.mock.invocationCallOrder[0],
      );
      expect(mockWebRouter.use.mock.invocationCallOrder[0]).toBeLessThan(
        mockWebRouter.use.mock.invocationCallOrder[1],
      );
    });

    it("answers admin API calls with Cache-Control: no-store", () => {
      Features.hasFeature.mockReturnValue(true);
      const mockWebRouter = { get: vi.fn(), post: vi.fn(), use: vi.fn(), param: vi.fn() };
      AdminUserManagementRouter.apply(mockWebRouter);

      const noStore = mockWebRouter.use.mock.calls[0][1];
      const res = { set: vi.fn() };
      const next = vi.fn();
      noStore({}, res, next);

      expect(res.set).toHaveBeenCalledWith("Cache-Control", "no-store");
      expect(next).toHaveBeenCalled();
    });

    it("hands the handlers a lowercase id, whatever the case of the path", () => {
      Features.hasFeature.mockReturnValue(true);
      const mockWebRouter = { get: vi.fn(), post: vi.fn(), use: vi.fn(), param: vi.fn() };
      AdminUserManagementRouter.apply(mockWebRouter);
      const [, check] = mockWebRouter.param.mock.calls.find(([name]) => name === "userId");
      const id = "507F1F77BCF86CD799439011";
      const req = { path: `/Admin/Users/api/users/${id}/admin`, params: { userId: id } };
      const next = vi.fn();
      check(req, {}, next, id, "userId");
      expect(next).toHaveBeenCalledOnce();
      expect(req.params.userId).toBe(id.toLowerCase());
    });

    it("refuses to change the own primary email with LDAP or SAML login", () => {
      Features.hasFeature.mockReturnValue(true);
      Features.externalAuthenticationSystemUsed.mockReturnValue(true);
      const mockWebRouter = { get: vi.fn(), post: vi.fn(), use: vi.fn(), param: vi.fn() };
      AdminUserManagementRouter.apply(mockWebRouter);
      const guard = mockWebRouter.post.mock.calls
        .find(([path]) => path.endsWith("/emails/set-primary"))
        .at(-2);
      const own = "507f1f77bcf86cd799439011";
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();
      guard({ session: { userId: own }, params: { userId: own.toUpperCase() } }, res, next);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(next).not.toHaveBeenCalled();
      guard({ session: { userId: own }, params: { userId: "507f1f77bcf86cd799439012" } }, res, next);
      expect(next).toHaveBeenCalledOnce();
      Features.externalAuthenticationSystemUsed.mockReturnValue(false);
    });

    it("rejects a malformed userId or projectId with 400 before the handler runs", () => {
      Features.hasFeature.mockReturnValue(true);
      const mockWebRouter = { get: vi.fn(), post: vi.fn(), use: vi.fn(), param: vi.fn() };
      AdminUserManagementRouter.apply(mockWebRouter);

      const validatorFor = (name) =>
        mockWebRouter.param.mock.calls.find((call) => call[0] === name)[1];
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const req = { path: "/admin/users/api/users/nope/projects", params: {} };

      const next = vi.fn();
      validatorFor("userId")(req, res, next, "507f1f77bcf86cd79943901x", "userId");
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "invalid_user_id" });
      expect(next).not.toHaveBeenCalled();

      validatorFor("projectId")(req, res, next, "123456789012", "projectId");
      expect(res.json).toHaveBeenLastCalledWith({ error: "invalid_project_id" });
      expect(next).not.toHaveBeenCalled();

      validatorFor("userId")(req, res, next, "507f1f77bcf86cd799439011", "userId");
      expect(next).toHaveBeenCalledTimes(1);
    });

    it("leaves ids outside the admin user pages to their own routes", () => {
      Features.hasFeature.mockReturnValue(true);
      const mockWebRouter = { get: vi.fn(), post: vi.fn(), use: vi.fn(), param: vi.fn() };
      AdminUserManagementRouter.apply(mockWebRouter);

      const validator = mockWebRouter.param.mock.calls.find((call) => call[0] === "userId")[1];
      const next = vi.fn();
      validator({ path: "/user/abc/tag" }, { status: vi.fn() }, next, "abc");
      expect(next).toHaveBeenCalledTimes(1);
    });
  });
});
