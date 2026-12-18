/**
 * Recoverable React Error Boundary for WikiWiz Stage & Root Shell (`src/client/shell/error-boundary.tsx`).
 *
 * Ensures that an unexpected render error inside any document, proposal hunk, or graph stage:
 * 1. Never unmounts the left `WikiWizSpine` or leaves a blank screen in DSH.
 * 2. Resets automatically as soon as `resetKey` changes (e.g. clicking another document, `Home`,
 *    or `Inbox` in the sidebar).
 * 3. Offers a 1-click `Return to Home` action that clears any persisted failing `spineTarget` in
 *    `sessionStorage` so WikiWiz recovers cleanly without restarting DSH.
 */

import { Component, type ErrorInfo, type ReactNode } from "react";

export interface WikiWizErrorBoundaryProps {
  /** Changing `resetKey` (such as switching spine targets) clears any captured error automatically. */
  readonly resetKey?: string;
  readonly boundaryId?: string;
  readonly title: string;
  readonly description: string;
  readonly returnHomeLabel: string;
  readonly retryLabel: string;
  readonly onReturnHome?: () => void;
  readonly onErrorCaught?: (error: Error, errorInfo: ErrorInfo) => void;
  readonly children?: ReactNode;
}

interface WikiWizErrorBoundaryState {
  readonly error: Error | null;
  readonly lastResetKey: string | undefined;
}

function normalizeCaughtError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  return new Error(typeof error === "string" ? error : "Unexpected rendering error");
}

export class WikiWizErrorBoundary extends Component<
  WikiWizErrorBoundaryProps,
  WikiWizErrorBoundaryState
> {
  static getDerivedStateFromProps(
    nextProps: Readonly<WikiWizErrorBoundaryProps>,
    prevState: WikiWizErrorBoundaryState,
  ): Partial<WikiWizErrorBoundaryState> | null {
    if (nextProps.resetKey !== prevState.lastResetKey) {
      return {
        error: null,
        lastResetKey: nextProps.resetKey,
      };
    }
    return null;
  }

  static getDerivedStateFromError(error: unknown): Partial<WikiWizErrorBoundaryState> {
    return {
      error: normalizeCaughtError(error),
    };
  }

  constructor(props: WikiWizErrorBoundaryProps) {
    super(props);
    this.state = {
      error: null,
      lastResetKey: props.resetKey,
    };
  }

  override componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.props.onErrorCaught?.(normalizeCaughtError(error), errorInfo);
  }

  private readonly handleReturnHome = (): void => {
    this.setState({ error: null });
    this.props.onReturnHome?.();
  };

  private readonly handleRetry = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) {
      return this.props.children ?? null;
    }

    const detail = error.message.trim();

    return (
      <div
        className="ww-error-boundary"
        role="alert"
        data-wikiwiz-error-boundary={this.props.boundaryId ?? "stage"}
      >
        <div className="ww-error-boundary-card">
          <h2 className="ww-error-boundary-title">{this.props.title}</h2>
          <p className="ww-error-boundary-desc">{this.props.description}</p>
          {detail.length > 0 ? (
            <p className="ww-error-boundary-detail" data-wikiwiz-error-detail="true">
              {detail}
            </p>
          ) : null}
          <div className="ww-error-boundary-actions">
            {this.props.onReturnHome ? (
              <button
                type="button"
                className="ww-btn ww-btn-primary ww-no-drag"
                data-wikiwiz-error-action="return-home"
                onClick={this.handleReturnHome}
              >
                {this.props.returnHomeLabel}
              </button>
            ) : null}
            <button
              type="button"
              className="ww-btn ww-no-drag"
              data-wikiwiz-error-action="retry"
              onClick={this.handleRetry}
            >
              {this.props.retryLabel}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
