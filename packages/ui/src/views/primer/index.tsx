/**
 * Governed Narrative `Home` Barrel (`src/client/views/primer/index.tsx`, `D009`, `WOS-59` / `WOS-60`).
 *
 * The legacy `Start here` `PrimerView` implementation is retired: the `Home` stage of
 * `WikiWebShell` mounts the governed Narrative `HomeView` (`views/primer/home.tsx`), which renders
 * canonical `wiki/home.md` with a direct WYSIWYG edit handoff, `InlineDocumentProposals` slots, a
 * quiet `Catch up` review link, and 1-click `home.bootstrap` drafting.
 *
 * `views/primer/` remains the home of the `Home` view so existing `src/client/views/primer/**`
 * scope ownership and import paths stay stable.
 */

export {
  default,
  HomeView,
  type HomeViewExtendedProps,
  PrimerOnboardingView,
  type PrimerOnboardingViewProps,
  ZeroProjectWelcomeView,
  type ZeroProjectWelcomeViewProps,
} from "./home.js";
export {
  humanizeFolderBasename,
  resolveOnboardingAvailableStarterModels,
  resolveOnboardingDefaultStarterModelId,
  resolveOnboardingEditableProjectName,
  resolvePrimerUnreadCount,
} from "./model.js";
