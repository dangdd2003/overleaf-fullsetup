import Settings from "@overleaf/settings";
import PandocConversionsRouter from "./app/src/PandocConversionsRouter.mjs";

// Access control on top of upstream's Pandoc conversions,
// which register their own routes when Settings.enablePandocConversions is on.
const PandocConversionsModule = {
  name: "pandoc-conversions",
  router: {
    applyNonCsrfRouter(webRouter) {
      if (!Settings.enablePandocConversions) return;
      PandocConversionsRouter.applyNonCsrfRouter(webRouter);
    },
  },
};

export default PandocConversionsModule;
