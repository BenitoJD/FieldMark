import React from 'react';

interface Props {
  children: React.ReactNode;
  fallback?: React.ReactNode;
  /** Short label for the crashed area (shown in the fallback). */
  area?: string;
}

interface State {
  hasError: boolean;
  errorMessage?: string;
}

const isStaleChunkError = (message: string): boolean =>
  /Failed to fetch dynamically imported module|Loading chunk|Importing a module script failed/i.test(message);

/**
 * Route-level error boundary. Any render error in a page keeps the app shell
 * alive (previously an uncaught error blanked the entire SPA) and offers a
 * recovery path. Stale-chunk errors (after a redeploy) reload once.
 */
export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorMessage: error?.message };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary] caught render error:', error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleHome = () => {
    window.location.hash = '#/dashboard';
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      const staleChunk = isStaleChunkError(this.state.errorMessage || '');
      return (
        <div
          className="flex min-h-[60dvh] w-full flex-col items-center justify-center bg-white px-4 py-10 text-center sm:px-6"
          role="alert"
        >
          <div className="mb-4 flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-full bg-rose-100 sm:h-16 sm:w-16">
            <svg className="h-7 w-7 text-rose-500 sm:h-8 sm:w-8" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <h2 className="mb-2 max-w-[22rem] break-words text-lg font-semibold text-slate-800 sm:text-xl 2xl:max-w-[30rem] 2xl:text-2xl">
            {this.props.area ? `This ${this.props.area} hit a problem` : 'Something went wrong'}
          </h2>
          <p className="mb-6 max-w-md text-sm leading-relaxed text-slate-600 2xl:max-w-lg 2xl:text-base">
            {staleChunk
              ? 'A newer version of the app is available. Reload to load the latest files.'
              : 'An unexpected error occurred. Your data is safe — reload to try again, or return to the dashboard.'}
          </p>
          <div className="flex w-full max-w-xs flex-col items-stretch justify-center gap-3 sm:w-auto sm:max-w-none sm:flex-row sm:items-center">
            <button
              onClick={this.handleReload}
              className="min-h-11 rounded-xl bg-primary px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            >
              Reload
            </button>
            <button
              onClick={this.handleHome}
              className="min-h-11 rounded-xl bg-slate-100 px-6 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
            >
              Back to dashboard
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
